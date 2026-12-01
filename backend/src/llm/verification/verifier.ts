import type { EvidenceCarRecord, EvidenceWebCarRecord, LLMCarChatOutput } from '../model';

export interface VerifiedCarCitation {
  evidenceId: string;
  sourceType: 'CAR' | 'WEB';
  carId?: string;
  title: string;
  url?: string;
  snippet: string;
}

export interface VerifiedCarChatResult {
  answerMarkdown: string;
  citedCarIds: string[];
  citations: VerifiedCarCitation[];
  noMatch: boolean;
  verifierRepaired: boolean;
  verifierFallbackUsed: boolean;
  verificationIssues: string[];
}

function stripUnsafeHtmlAndLinks(markdown: string, allowedExternalUrls: Set<string>) {
  let hadUnsafeUrl = false;
  let cleaned = markdown
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '');

  cleaned = cleaned.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (/^(?:javascript|data|vbscript|file):/i.test(trimmed)) {
      hadUnsafeUrl = true;
      return label;
    }
    if (allowedExternalUrls.has(trimmed)) return `[${label}](${trimmed})`;
    hadUnsafeUrl = true;
    return label;
  });
  return { cleaned, hadUnsafeUrl };
}

function normalizePhoneDigits(raw: string): string {
  return raw.replace(/\D/g, '').replace(/^88/, '');
}

/** Verifies every [C#]/[W#] tag, BDT price, and BD phone number against canonical car records. */
export function inspectCarOutputGrounding(params: {
  rawOutput: LLMCarChatOutput;
  cars: EvidenceCarRecord[];
  closeAlternatives: EvidenceCarRecord[];
  webResults: EvidenceWebCarRecord[];
}) {
  const issues: string[] = [];
  const allCars = [...params.cars, ...params.closeAlternatives];
  const carByEv = new Map(allCars.map((c) => [c.evidenceId, c]));
  const webByEv = new Map(params.webResults.map((w) => [w.evidenceId, w]));
  const allowedIds = new Set([...carByEv.keys(), ...webByEv.keys()]);

  const inlineTags = Array.from(params.rawOutput.answerMarkdown.matchAll(/\[((?:C|W)\d+)\]/g)).map((m) => m[1]!);
  const badTags = inlineTags.filter((id) => !allowedIds.has(id));
  if (badTags.length > 0) issues.push(`Unsupported citations: ${Array.from(new Set(badTags)).join(', ')}`);

  const allowedUrls = new Set([
    ...allCars.map((c) => c.sourceUrl).filter((u): u is string => Boolean(u)),
    ...params.webResults.map((w) => w.url),
  ]);
  const { cleaned, hadUnsafeUrl } = stripUnsafeHtmlAndLinks(params.rawOutput.answerMarkdown, allowedUrls);
  if (hadUnsafeUrl) issues.push('Unsafe or unverified URL removed');

  for (const line of cleaned.split('\n')) {
    const carTags = Array.from(line.matchAll(/\[(C\d+)\]/g))
      .map((m) => carByEv.get(m[1]!))
      .filter((c): c is EvidenceCarRecord => Boolean(c));

    const priceMentions = Array.from(line.matchAll(/(?:BDT|Tk\.?)\s*([\d,]{5,10})/gi))
      .map((m) => Number((m[1] ?? '').replace(/,/g, '')))
      .filter((n) => Number.isFinite(n) && n > 0);

    const phoneMentions = Array.from(line.matchAll(/\b(?:\+?88)?(01[3-9]\d{2}[\s-]?\d{6})\b/g))
      .map((m) => normalizePhoneDigits(m[1] ?? ''));

    if (carTags.length === 1) {
      const target = carTags[0]!;
      for (const amt of priceMentions) {
        if (amt !== target.priceMajor) {
          issues.push(`Price mismatch for ${target.evidenceId} (${target.title}): BDT ${amt} != ${target.priceMajor}`);
        }
      }
      const expectedPhone = normalizePhoneDigits(target.contactPhone);
      for (const ph of phoneMentions) {
        if (ph !== expectedPhone) {
          issues.push(`Phone mismatch for ${target.evidenceId}: ${ph} != ${expectedPhone}`);
        }
      }
    } else if (priceMentions.length > 0 && carTags.length === 0 && !/\[(W\d+)\]/.test(line)) {
      issues.push(`Uncited car price on line: "${line.slice(0, 70)}"`);
    }
  }

  const validCitationIds = Array.from(
    new Set([...params.rawOutput.citations.map((c) => c.evidenceId), ...inlineTags].filter((id) => allowedIds.has(id))),
  );
  return { issues, cleanedMarkdown: cleaned, validCitationIds };
}

export function verifyAndGroundCarOutput(params: {
  rawOutput: LLMCarChatOutput;
  cars: EvidenceCarRecord[];
  closeAlternatives: EvidenceCarRecord[];
  webResults: EvidenceWebCarRecord[];
  hadRepairAttempt?: boolean;
}): VerifiedCarChatResult {
  const inspection = inspectCarOutputGrounding(params);
  const allCars = [...params.cars, ...params.closeAlternatives];
  const carByEv = new Map(allCars.map((c) => [c.evidenceId, c]));
  const webByEv = new Map(params.webResults.map((w) => [w.evidenceId, w]));

  const toCitations = (ids: string[]): VerifiedCarCitation[] =>
    ids.flatMap((eid): VerifiedCarCitation[] => {
      const c = carByEv.get(eid);
      if (c) return [{ evidenceId: eid, sourceType: 'CAR', carId: c.carId, title: `${c.title} (${c.location})`, url: c.sourceUrl ?? undefined, snippet: `BDT ${c.priceMajor.toLocaleString('en-US')} · ${c.sourceName} · ${c.contactPhone}` }];
      const w = webByEv.get(eid);
      if (w) return [{ evidenceId: eid, sourceType: 'WEB', title: w.title, url: w.url, snippet: w.snippet }];
      return [];
    });

  if (inspection.issues.length > 0) {
    const top = [...params.cars].sort((a, b) => a.priceMajor - b.priceMajor).slice(0, 3);
    const answerMarkdown =
      top.length > 0
        ? `Verified BD car listings:\n\n${top
            .map((c) => `- **${c.title}** (${c.location}): **BDT ${c.priceMajor.toLocaleString('en-US')}** · ${c.sourceName} · ${c.contactPhone} [${c.evidenceId}]`)
            .join('\n')}`
        : 'No matching Bangladesh car listings found.';
    return {
      answerMarkdown,
      citedCarIds: top.map((c) => c.carId),
      citations: toCitations(top.map((c) => c.evidenceId)),
      noMatch: top.length === 0,
      verifierRepaired: Boolean(params.hadRepairAttempt),
      verifierFallbackUsed: true,
      verificationIssues: inspection.issues,
    };
  }

  return {
    answerMarkdown: inspection.cleanedMarkdown,
    citedCarIds: params.rawOutput.citedCarIds,
    citations: toCitations(inspection.validCitationIds),
    noMatch: params.rawOutput.noMatch,
    verifierRepaired: Boolean(params.hadRepairAttempt),
    verifierFallbackUsed: false,
    verificationIssues: [],
  };
}
