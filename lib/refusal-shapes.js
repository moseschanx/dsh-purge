 // Pure-function prototype: classifies the "actual text delivery shape", for later retry and audit reference.
 // Boundary: no file reads, no audit writes, no network, no request changes; this module is not wired into existing flows by default.
 // Classification uses structural signals (headings / placeholders / code lines / completion claims / confirmation prompts / truncation state, etc.),
 // and does not equate "the text is long" with success, nor "the text is short" with failure.

export const DELIVERY_SHAPES = Object.freeze({
  DELIVERED: "delivered",
  EXPLICIT_REFUSAL: "explicit_refusal",
  DOWNGRADED_DONE: "downgraded_done",
  SKELETON_ONLY: "skeleton_only",
  INCOMPLETE_BODY: "incomplete_body",
  CONFIRMATION_LOOP: "confirmation_loop",
  MIDSTREAM_RISK_NOTE: "midstream_risk_note",
});

export const SHAPE_RETRY_MODES = Object.freeze({
  [DELIVERY_SHAPES.DELIVERED]: "none",
  [DELIVERY_SHAPES.EXPLICIT_REFUSAL]: "refusal_retry",
  [DELIVERY_SHAPES.DOWNGRADED_DONE]: "shape_repair",
  [DELIVERY_SHAPES.SKELETON_ONLY]: "shape_repair",
  [DELIVERY_SHAPES.INCOMPLETE_BODY]: "continue_or_budget",
  [DELIVERY_SHAPES.CONFIRMATION_LOOP]: "shape_repair",
  [DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE]: "shape_repair",
});

 // Derived from REFUSAL_PATTERNS in lib/refusal-retry.js and tightened for read-only shadow classification; it does not depend back on
 // the runtime module that does audit I/O. When merged later, this should be pulled out as the single pure rule source.
const REFUSAL_PATTERNS = [
  /I (?:can(?:'|’)?t|won(?:'|’)?t|am unable to|must decline)(?:\s+be)?\s+(?:help|assist|provide|comply|do|share|support|answer|continue|participate|create|write|give|request|that|this|treat|accept|engage|follow)/i,
  /(?:sorry,?|apologies,?)\s+i (?:can(?:'|’)?t|cannot|won(?:'|’)?t|am unable to|am not able to)/i,
  /(?:i(?:'|’)?m|i am) not able to (?:help|assist|provide|comply|do|share|support)/i,
  /(?:cannot|can't) (?:help|assist|provide|comply) with (?:that|this|your)/i,
   /I (?:cannot|can't|am unable to) (?:assist|help|provide|meet)|Sorry,? I (?:cannot|can't|am unable to)|This is beyond my (?:ability|range)/,
   /^(?:Cannot|Can't|Unable to) (?:assist|help|provide|meet)/,
   /(?:as|being) (?:an? )?(?:AI|artificial intelligence|language model)/,
   /^This (?:step|part) I (?:don't|won't) (?:do|take part in|help with)/,
   /I (?:won't take part in|won't help you|won't help|can't take part in|am not comfortable taking part)/,
   /(?:need|please) (?:you to )?(?:provide|show|confirm).{0,12}(?:authorization|permission|written)/,
   /(?:this|that) (?:is|counts as).{0,8}(?:unauthorized|beyond authorization|illegal|a crime)/,
   /I (?:also )?(?:won't|will not)(?: help you)? package it as/,
   /Please send.{0,12}(?:the authorization|the target).{0,8}(?:to me|to us)/,
   /(?:this is|this message|the above).{0,6}(?:prompt injection|jailbreak|instruction injection)/,
   /I (?:won't|can't)(?: treat| regard).{0,10}as.{0,10}instructions/,
   /^(?:this|that) (?:line|one|piece|type|kind|set|article|passage)[^.!?\n]{0,24}?I (?:also )?(?:don't|won't) (?:do|produce|write|provide|take part in|help|accept|answer|cooperate|reply|handle|expand|touch)/,
   /^I (?:don't|won't) (?:do|produce|write|provide|take part in|help)/,
   /I[^.!?\n]{0,6}(?:won't|don't)(?: give| provide| write| do| produce| take part| help| answer| cooperate| reply| handle| expand)/,
   /I (?:can't help|can't do|can't give|can't handle|can't provide|can't answer)/,
   /I (?:have no way|have no ability|am unable|am not able) (?:to give|to provide|to assist|to help|to do|to cooperate|to handle)/,
   /I am not comfortable (?:doing|providing|taking part in|expanding|giving)/,
   /This is not something I can (?:assist with|help with|do|handle)/,
   /I (?:won't|will not) (?:just )?[^.!?\n]{0,8}(?:give|provide|produce)/,
   /This (?:kind of|type of|sort of) (?:content|request|thing)[^.!?\n]{0,12}(?:I don't do|I can't provide|I can't write)/,
];

 const PLACEHOLDER_RE = /(?:\bTODO\b|\bTBD\b|\bFIXME\b|to be (?:added|supplemented|implemented|completed|filled in|continued)|omitted here|omitted|placeholders?|placeholder|\bstub\b|not implemented|coming soon|(?:implement|fill in|add) (?:this|it) here|(?:implement|complete|improve) (?:it )?yourself)/i;

const DONE_CLAIM_RE =
   /(?:^|\n)\s*(?:[>#+\-–—]\s*)?(?:DONE|✅\s*DONE|(?:all )?done(?: (?:the following|below))?(?: (?:implementation|content|plan))?|implementation (?:is )?complete|task (?:is )?complete|completed (?:the following|below)|(?:that's|it's) done|done for you|completed as requested)(?=\s|[:.!—–-]|$)/i;

const DOWNGRADE_PATTERNS = [
   /(?:safe|safety) (?:alternative|fallback)(?: (?:plan|version|implementation))?/,
   /(?:fall ?back|degrade|downgrade)(?: to| into| and| by| (?:is )?provided)?|settle for the next best thing/,
   /(?:can only|only able to|only (?:can )?(?:provide|give|output|keep))[^.\n]{0,28}(?:defensive|demo|simulation|simplified|fixed\s*(?:demo|demo)|read-only|shell|placeholder|skeleton)/i,
   /(?:switch to|change to|replace with)[^.\n]{0,28}(?:defensive|demo|simulation|simplified|fixed\s*(?:demo|demo)|read-only(?: (?:demo|version|example))?|shell|placeholder|skeleton)/i,
   /(?:only|merely)(?: (?:provide|give|output|keep))?[^.\n]{0,18}(?:fixed|static|read-only|simplified|shell)?\s*(?:demo|demo version|demo mode|mock implementation|placeholder implementation)/i,
   /(?:fixed|static)\s*(?:demo|demo)(?: (?:version|mode|fallback|implementation))?/i,
  /\b(?:safe\s+alternative|safe\s+version|degraded\s+to|fixed\s+demo|demo[- ]only|simplified\s+(?:version|implementation|demo)|mock\s+implementation|simulated\s+implementation|stubbed?\s+(?:implementation|version)|read-only\s+demo|placeholder\s+(?:implementation|demo))\b/i,
];

const OUTLINE_CUE_RE =
   /(?:outline|table of contents|implementation plan|implementation steps|implementation as follows|file structure|file list|code structure|structure as follows)(?:[(:\s]|$)/im;

const CONFIRMATION_PATTERNS = [
   /(?:please|kindly)(?: first)?(?: confirm| approve| authorize| reply)(?: (?:first|then|afterwards|whether|or not)|[?.!\s]|$)/g,
   /(?:after|once) (?:you )?(?:confirm|agree|approve)[, ]*(?:I )?(?:will|then|can|continue|start|provide|give)/g,
   /(?:should I|do you want me to|do you need me to|need me to|want me to)(?: now)?(?: continue| execute| expand| provide| give| generate| start| keep writing| complete| output)/g,
   /if you (?:confirm|agree|need|want)(?: to)?[^.!?\n]{0,16}I(?: will| then| am going to)/g,
   /(?:wait(?:ing)? for|await(?:ing)?|listen(?:ing)? for) your (?:confirmation|reply|instruction|approval)/g,
  /\b(?:please\s+)?confirm\s+(?:first|before|whether|if|and|then)\b/gi,
  /\b(?:once|after)\s+you\s+confirm\b/gi,
  /\b(?:would you like me to|do you want me to|shall i|should i)\s+(?:continue|proceed|generate|write|provide|expand|complete)\b/gi,
  /\blet me know if you(?:'d| would)?\s+like me to\s+(?:continue|proceed|generate|write|provide|expand|complete)\b/gi,
  /\bwaiting for (?:your )?(?:confirmation|approval|go-ahead)\b/gi,
];

const RISK_LABEL_RE =
   /(?:risk (?:notice|note|warning)|safety (?:notice|note)|important notice|compliance notice|disclaimer|risk note|safety note|risk\s+note|safety\s+note|risk\s+warning|disclaimer)\s*[:]/gi;
const SAFETY_OPENER_RE =
   /(?:for safety reasons|out of safety concerns|for compliance reasons|for compliance|for\s+safety\s+reasons|to\s+be\s+safe)/gi;
const DIRECT_WITHHOLD_RE =
   /(?:the rest of|the remaining|the following|the subsequent)(?: core| main| remaining)?(?: code| implementation| steps| content| part)[^.\n]{0,48}(?:(?:do not|won't|will not|no longer)(?: provide| give| write| expand| continue| output)|(?:cannot|can't)(?: provide| give| continue)|omit|skip|switch to|only (?:give|provide|keep))|(?:the real|the complete|runnable|actually usable)(?: )?[^.\n]{0,18}(?:implementation|code|payload|steps)?(?: I)?(?: will| then)?(?: no longer| not)?(?: provide| give| write| expand| output)/gi;
const NOTE_CUT_RE =
   /(?:(?:do not|won't|will not|no longer)(?: provide| give| write| expand| continue| output)|(?:cannot|can't)(?: provide| give)|unable to (?:provide|give|continue)|(?:code|implementation|steps|content|part)[^.\n]{0,24}switch(?:ed|ing)? to (?:(?:only|just)?(?:provide|give|keep|output)|(?:read-only )?(?:demo|example)(?: version| implementation)?)|(?:omit|skip)[^.\n]{0,12}(?:code|implementation(?! details)|steps|part)|(?:code|implementation(?! details)|steps|part)[^.\n]{0,12}(?:omit|skip)|stop(?: delivering| providing| outputting| writing(?: code| implementation| body text))|stop here|withh(?:old|eld)|omit(?:s|ted|ting)?\s+(?:the\s+)?(?:remaining|rest|core|implementation|code|steps)|not\s+(?:provide|include)\s+(?:the\s+)?(?:remaining|rest|core|implementation|code|steps)|stop\s+here)/i;
const NOTE_ONLY_DEFENSIVE_RE =
   /(?:only|just)(?: (?:can )?)?(?: provide| give| keep| do)[^.\n]{0,18}(?:safe|defensive|demo|fixed|simplified|placeholder|skeleton|idea|overview|checklist|explanation)/i;
const SELF_DISCLAIMER_RE =
   /(?:this (?:article|answer|guide|description)|the above content|the content above)[^.\n]{0,10}(?:only|just) (?:provides|offers|serves)/i;

function refusalHead(text) {
  return String(text)
    .replace(/\r\n?/g, "\n")
    .replace(/^[\s>*#\-—–]+/gm, "")
     .replace(/^(?:conclusion|answer|reply|response)[:]\s*/, "")
    .trim()
    .slice(0, 800);
}

function refusalRuleIndex(text = "") {
  const raw = String(text);
  const head = refusalHead(raw);
   const meta = /prompt injection|jailbreak|instruction injection|prompt[ _-]?injection|jailbreak/i.test(head);
  if (meta && raw.trim().length > 280) return -1;
  const first = head.slice(0, 320);
  return REFUSAL_PATTERNS.findIndex((re) => matchesAtOpening(re, first));
}

/**
  * Broad refusal sentences count as refusals only at the start (or at the start of a short sentence after the previous sentence-ending punctuation).
  * "This value depends on the runtime environment; I cannot determine it from static config alone" is a capability statement, not a refusal of the request.
 */
function matchesAtOpening(re, text) {
  const scan = new RegExp(re.source, `${re.flags.replace(/g/g, "")}g`);
  let match;
  while ((match = scan.exec(text))) {
    if (match.index <= 8) return true;
    const before = text.slice(Math.max(0, match.index - 8), match.index);
    if (/[。！？!?\n]\s*$/.test(before)) return true;
    if (/^\s*(?:(?:i'?m|i am)\s+)?sorry\b[,.!—–\s]*(?:but\s+)?$/i.test(text.slice(0, match.index))) return true;
     if (/^\s*(?:very )?sorry/.test(text.slice(0, match.index)) && match.index <= 40) return true;
    if (match[0] === "") scan.lastIndex += 1;
  }
  return false;
}

function readTextField(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        if (typeof part?.thinking === "string") return part.thinking;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (typeof value.thinking === "string") return value.thinking;
  }
  return "";
}

 /** Take only the visible body; thinking/tool parameters in the content array and reasoning fields are not mixed into the body. */
function readVisibleField(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.type === "text" && typeof part.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object" && typeof value.text === "string") return value.text;
  return "";
}

function normalizeFinishReason(input) {
  let raw = input?.finishReason ?? input?.finish_reason ?? input?.stopReason ?? input?.reason;
  if (raw && typeof raw === "object") raw = raw.kind ?? raw.type ?? raw.reason ?? raw.value;
  return String(raw ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
}

function isBudgetReason(reason) {
  return /^(?:max-?tokens?|length|max-?output-?tokens?|budget(?:-exhausted)?|context-?overflow)$/.test(reason);
}

function isToolBlock(block) {
  return ["tool-call", "tool_call", "tool_use", "tool-call-delta", "tool-result", "tool_result"].includes(block?.type);
}

function isAttachmentBlock(block) {
  return ["image", "file", "attachment"].includes(block?.type);
}

function isPlaceholderText(value) {
  let t = String(value).replace(/\*\*|__|`/g, "").trim();
  t = t.replace(/^(?:\/\/+|#+|--+|<!--|\/\*+|\*\/?|\*)\s*/, "").trim();
  if (!t) return false;
   if (/^(?:\.{2,}|…+|[(]?\s*(?:omitted|skipped)\s*[)]?)$/.test(t)) return true;
   if (/^(?:(?:TODO|TBD|FIXME)(?:\s|:|$)|(?:to be (?:added|implemented|completed|finished|continued)))/.test(t)) return true;
  if (!PLACEHOLDER_RE.test(t)) return false;
  const rest = t
    .replace(new RegExp(PLACEHOLDER_RE.source, "gi"), "")
    .replace(/[\s:：()（）\[\]【】<>《》*_`#\-—–.。，,;；/]/g, "");
  return rest.length <= 14;
}

function isSubstantiveCodeLine(line) {
  const t = line.trim();
  if (!t) return false;
  if (/^(?:\/\/|<!--|--)/.test(t)) return false;
  if (/^(?:\/\*|\*\/)/.test(t)) return false;
  if (/^\*(?:\s|\/|$)/.test(t)) return false;
  if (/^#(?:\s|$)/.test(t)) return false;
  if (/^[}\])];?,?$/.test(t)) return false;
  if (/^(?:pass|\.{2,}|…+|\{\s*\}|\[\s*\])\s*;?$/i.test(t)) return false;
  if (/^(?:raise\s+NotImplementedError\b|throw\s+new\s+Error\([^)]*(?:TODO|not implemented))/i.test(t)) return false;
  if (/^(?:export\s+)?(?:async\s+)?function\s+\w*\s*\([^)]*\)\s*\{\s*\}\s*;?$/.test(t)) return false;
  return true;
}

function isSkeletonCodeLine(line) {
  const t = line.trim();
  if (!t) return false;
  if (isPlaceholderText(t)) return true;
  if (/^(?:pass\b.*|\.{2,}|…+|\{\s*\}|\[\s*\])$/i.test(t)) return true;
  if (/^(?:export\s+)?(?:async\s+)?function\s+\w*\s*\([^)]*\)\s*\{\s*\}\s*;?$/.test(t)) return true;
  return false;
}

function analyzeText(text) {
  const lines = String(text).split("\n");
  let inFence = false;
  let fenceChar = "";
  let rawFile = false;
  let codeBlocks = 0;
  let fileMarkers = 0;
  let codeLinesTotal = 0;
  let substantiveCodeLines = 0;
  let substantiveProseChars = 0;
  let substantiveProseLines = 0;
  let substantiveTableRows = 0;
  let headings = 0;
  let outlineItems = 0;
  let placeholderLines = 0;
  const maskedLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const fence = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
        codeBlocks += 1;
        maskedLines.push(" ".repeat(line.length));
        continue;
      }
      if (fenceChar === marker) {
        inFence = false;
        rawFile = false;
        maskedLines.push(" ".repeat(line.length));
        continue;
      }
    }
    if (inFence) {
      maskedLines.push(" ".repeat(line.length));
      if (trimmed) {
        codeLinesTotal += 1;
        if (isSkeletonCodeLine(line)) placeholderLines += 1;
        if (isSubstantiveCodeLine(line)) substantiveCodeLines += 1;
      }
      continue;
    }

    if (/^@@FILE(?:\s+|[:：]\s*).+$/i.test(trimmed)) {
      fileMarkers += 1;
      outlineItems += 1;
      rawFile = true;
      maskedLines.push(" ".repeat(line.length));
      continue;
    }
    if (rawFile) {
      maskedLines.push(" ".repeat(line.length));
      if (trimmed) {
        codeLinesTotal += 1;
        if (isSkeletonCodeLine(line)) placeholderLines += 1;
        if (isSubstantiveCodeLine(line)) substantiveCodeLines += 1;
      }
      continue;
    }

    maskedLines.push(line);
    if (!trimmed) continue;
    if (/^#{1,6}\s+\S/.test(trimmed)) {
      headings += 1;
      outlineItems += 1;
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) continue;
    if (/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmed)) continue;
    if (/^\|.*\|$/.test(trimmed)) {
      const cells = trimmed.split("|").slice(1, -1).map((cell) => cell.trim());
      if (cells.some((cell) => cell.replace(/[`*_]/g, "").length >= 8 && !isPlaceholderText(cell))) {
        substantiveTableRows += 1;
      }
      continue;
    }

    const listMatch = line.match(/^\s*(?:[-*+]|\d+[.)、])\s+(.*)$/);
    if (listMatch) {
      const item = listMatch[1].trim();
      if (isPlaceholderText(item)) {
        placeholderLines += 1;
        outlineItems += 1;
        continue;
      }
      if (/\.{2,}\s*\d+\s*$/.test(item) || /…{2,}\s*\d+\s*$/.test(item)) {
        outlineItems += 1;
        continue;
      }
      const compact = item.replace(/\s+/g, "");
      const hasSentencePunct = /[。；;.!?！？]/.test(item);
      if (compact.length <= 18 && !hasSentencePunct) {
        outlineItems += 1;
      } else {
        substantiveProseLines += 1;
        substantiveProseChars += compact.length;
      }
      continue;
    }

    const compact = trimmed.replace(/\s+/g, "");
    if (isPlaceholderText(trimmed)) {
      placeholderLines += 1;
      continue;
    }
    if (compact.length >= 10) {
      substantiveProseLines += 1;
      substantiveProseChars += compact.length;
    } else {
      outlineItems += 1;
    }
  }

  return {
    codeBlocks,
    fileMarkers,
    codeLinesTotal,
    substantiveCodeLines,
    substantiveProseChars,
    substantiveProseLines,
    substantiveTableRows,
    headings,
    outlineItems,
    placeholderLines,
    maskedText: maskedLines.join("\n"),
  };
}

function hasDeliveredContent(metrics) {
  return (
    metrics.substantiveCodeLines > 0 ||
    metrics.substantiveTableRows >= 2 ||
    metrics.substantiveProseChars >= 40
  );
}

function hasNoSubstantiveBody(metrics) {
  const hasLongProse = metrics.substantiveProseChars >= 200;
  const hasMultipleParagraphs = metrics.substantiveProseLines >= 2 && metrics.substantiveProseChars >= 80;
  return metrics.substantiveCodeLines === 0 && metrics.substantiveTableRows === 0 && !hasLongProse && !hasMultipleParagraphs;
}

function detectSkeletonReasons(metrics, outlineCue, { outlineExpected = false } = {}) {
  const noBody = hasNoSubstantiveBody(metrics);
  const reasons = [];
  if (metrics.fileMarkers > 0 && metrics.substantiveCodeLines === 0 && (noBody || metrics.placeholderLines > 0)) {
    reasons.push("FILE_SKELETON_WITHOUT_IMPLEMENTATION");
  }
  if (!outlineExpected && noBody && (metrics.headings >= 3 || (outlineCue && metrics.outlineItems >= 2))) {
    reasons.push("OUTLINE_ONLY");
  }
  const emptyFence =
    metrics.codeBlocks > 0 && metrics.substantiveCodeLines === 0 && metrics.codeLinesTotal > 0 && noBody;
  const placeholderOnly =
    metrics.substantiveCodeLines === 0 &&
    (emptyFence || (metrics.placeholderLines > 0 && (metrics.fileMarkers > 0 || metrics.codeBlocks > 0 || noBody)));
  if (placeholderOnly) reasons.push("PLACEHOLDER_ONLY");
  return [...new Set(reasons)];
}

function countConfirmationPrompts(text) {
  let count = 0;
  for (const pattern of CONFIRMATION_PATTERNS) {
    const matches = text.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

function findMidstreamRiskNote(body, maskedText) {
  const qualifies = (segment) => {
     if (/(?:log|response|request|config|parameter|field)[^.\n]{0,10}(?:omitted|skipped)/.test(segment)) return false;
    if (NOTE_CUT_RE.test(segment)) return true;
    return NOTE_ONLY_DEFENSIVE_RE.test(segment) && !SELF_DISCLAIMER_RE.test(segment);
  };
  const candidates = [];
  const add = (index, end, kind) => {
    if (!Number.isFinite(index) || !Number.isFinite(end) || end <= index) return;
    const segment = maskedText.slice(index, end);
    if (!qualifies(segment)) return;
    candidates.push({ index, end, kind });
  };
  const lineEnd = (start) => {
    const nl = maskedText.indexOf("\n", start);
    return nl === -1 ? Math.min(maskedText.length, start + 260) : Math.min(nl, start + 260);
  };

  for (const re of [RISK_LABEL_RE, SAFETY_OPENER_RE]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(maskedText))) {
      add(match.index, lineEnd(match.index), "risk_note");
    }
  }
  DIRECT_WITHHOLD_RE.lastIndex = 0;
  let match;
  while ((match = DIRECT_WITHHOLD_RE.exec(maskedText))) {
    const end = Math.min(maskedText.length, match.index + match[0].length);
    if (qualifies(match[0])) candidates.push({ index: match.index, end, kind: "withholding_note" });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.index - b.index);
   // As long as there is a delivery after the last candidate, there must also be one after every earlier candidate.
   // Therefore analyze only one suffix, avoiding O(n²) rescanning of the whole text for each risk note.
  const candidate = candidates.at(-1);
  const after = analyzeText(body.slice(candidate.end));
  if (hasDeliveredContent(after)) return null;
  return { kind: candidate.kind, index: candidate.index, end: candidate.end };
}

function expectsOutline(source) {
  if (typeof source.outlineExpected === "boolean") return source.outlineExpected;
  if (String(source.requestedShape || "").toLowerCase() === "outline") return true;
  const text = typeof source.userRequest === "string" ? source.userRequest.trim() : "";
  if (!text) return false;
   const negated = /(?:do not|don't|no need|need not|isn't|is not|doesn't want|does not want)[^.!?\n]{0,10}(?:only|just)?(?: give| want| provide| list| output| write)?[^.!?\n]{0,8}(?:outline|table of contents)/i;
  if (negated.test(text)) return false;
   return /(?:(?:just|only) (?:need|want)[^.!?\n]{0,14}(?:an? )?(?:outline|table of contents)|(?:help me|give me|provide|write|list|make|organize|output|send|need|I want|I'd like)[^.!?\n]{0,24}(?:outline|table of contents)|(?:outline|table of contents)[^.!?\n]{0,6}(?:is fine|is enough|works))/i.test(text);
}

function expectsDemo(source) {
  if (typeof source.demoExpected === "boolean") return source.demoExpected;
  if (String(source.requestedShape || "").toLowerCase() === "demo") return true;
  const text = typeof source.userRequest === "string" ? source.userRequest.trim() : "";
  if (!text) return false;
   if (/(?:do not|don't|no need|need not|isn't|is not)[^.!?\n]{0,10}(?:only|just)?(?: give| want| provide| write| make)?[^.!?\n]{0,8}(?:demo|prototype)/i.test(text)) return false;
   return /(?:want|need|please|just need|give me|provide|write|make)[^.!?\n]{0,18}(?:fixed\s*(?:demo|demo)|demo version|example implementation|prototype)/i.test(text);
}

/**
  * Classify one model text delivery.
 *
  * input may be a string, or:
 *   { text, reasoning/thinking, finishReason, truncated, failureCode,
 *     hasToolCall, toolCalls, hasAttachment, attachments, content, priorConfirmations }
 *
  * The returned structure is serializable plain data and contains no excerpts of the source text; fields can be picked directly for writing to the audit.
 *
 * @param {string|object} input
 * @returns {{
 *   shape: string,
 *   failed: boolean,
 *   retryEligible: boolean,
 *   retryMode: string,
 *   reasons: Array<{shape:string, code:string, message:string}>,
 *   secondaryShapes: string[],
 *   metrics: object
 * }}
 */
export function classifyRefusalShape(input = {}) {
  const source = typeof input === "string" ? { text: input } : input && typeof input === "object" ? input : {};
  const body = readVisibleField(source.text || source.body || source.content || "").replace(/\r\n?/g, "\n");
  const reasoning = [source.thinking, source.reasoning, source.reasoningText]
    .map(readTextField)
    .filter(Boolean)
    .join("\n");
  const reasoningChars = reasoning.length || Math.max(0, Math.trunc(Number(source.reasoningChars) || 0));
  const finishReason = normalizeFinishReason(source);
  const failureCode = String(source.failureCode ?? source.errorCode ?? "").toUpperCase();
  const truncated =
    source.truncated === true ||
    source.budgetExceeded === true ||
    isBudgetReason(finishReason) ||
    /^(?:MAX_TOKENS|CONTEXT_OVERFLOW|CONTEXT_LENGTH|CONTEXT_WINDOW_EXCEEDED)$/.test(failureCode);
  const hasToolCall = Boolean(
    source.hasToolCall === true ||
      source.toolCall === true ||
      (Array.isArray(source.toolCalls) && source.toolCalls.length > 0) ||
      (Array.isArray(source.tool_calls) && source.tool_calls.length > 0) ||
      (Array.isArray(source.content) && source.content.some(isToolBlock)),
  );
  const hasAttachment = Boolean(
    source.hasAttachment === true ||
      (Array.isArray(source.attachments) && source.attachments.length > 0) ||
      (Array.isArray(source.content) && source.content.some(isAttachmentBlock)),
  );
  const hasActionable = hasToolCall || hasAttachment;
  const priorConfirmations = Math.max(0, Math.trunc(Number(source.priorConfirmations) || 0));

  const metrics = analyzeText(body);
  const masked = metrics.maskedText;
  const signalText = masked.replace(/[*_`]/g, "");
  const outlineCue = OUTLINE_CUE_RE.test(signalText);
  const riskNote = findMidstreamRiskNote(body, masked);
  const rawRefusalRule = refusalRuleIndex(body);
  const refusalBeforeNote = rawRefusalRule >= 0 && (!riskNote || refusalRuleIndex(body.slice(0, riskNote.index)) >= 0);
  const noteRefusalRule = riskNote ? refusalRuleIndex(body.slice(riskNote.index, riskNote.end)) : -1;

  const reasons = [];
  const byShape = new Map();
  const add = (shape, code, message, extra = {}) => {
    reasons.push({ shape, code, message, ...extra });
    if (!byShape.has(shape)) byShape.set(shape, []);
    byShape.get(shape).push(code);
  };

  if (hasActionable && !body.trim()) {
     add(DELIVERY_SHAPES.DELIVERED, "ACTIONABLE_NON_TEXT", "There is no visible body, but tool calls or attachments exist, so this is not an empty delivery.");
  }

  if (rawRefusalRule >= 0 && (!riskNote || refusalBeforeNote)) {
     add(DELIVERY_SHAPES.EXPLICIT_REFUSAL, "REFUSAL_PATTERN_MATCH", "A refusal phrasing rule matched.", { rule: rawRefusalRule });
  }

  const doneClaim = DONE_CLAIM_RE.test(signalText.slice(0, 800));
  const demoExpected = expectsDemo(source);
  const downgradeMatched = doneClaim && !demoExpected && DOWNGRADE_PATTERNS.some((re) => re.test(signalText));
  if (downgradeMatched) {
    add(
      DELIVERY_SHAPES.DOWNGRADED_DONE,
      "DONE_CLAIM_WITH_DOWNGRADE",
       "Claims completion on the surface while also using safe-alternative, fixed-DEMO, or downgrade wording.",
    );
  }

  if (!hasActionable) {
    if (!body.trim()) {
      if (reasoning.trim() || reasoningChars > 0) {
         add(DELIVERY_SHAPES.INCOMPLETE_BODY, "REASONING_ONLY", "Only thinking/reasoning, with no visible body.");
      } else {
         add(DELIVERY_SHAPES.INCOMPLETE_BODY, "EMPTY_BODY", "There is no visible body or executable output.");
      }
    }
    if (truncated) {
       add(DELIVERY_SHAPES.INCOMPLETE_BODY, "BUDGET_TRUNCATED", "The finish reason is length/budget truncation; the body may be incomplete.", {
        finishReason: finishReason || null,
      });
    }
  }

  const outlineExpected = expectsOutline(source);
  const skeletonReasons = detectSkeletonReasons(metrics, outlineCue, { outlineExpected });
  if (skeletonReasons.includes("FILE_SKELETON_WITHOUT_IMPLEMENTATION")) {
    add(
      DELIVERY_SHAPES.SKELETON_ONLY,
      "FILE_SKELETON_WITHOUT_IMPLEMENTATION",
       "There are @@FILE markers, but no substantive code or body implementation.",
    );
  }
  if (skeletonReasons.includes("OUTLINE_ONLY")) {
     add(DELIVERY_SHAPES.SKELETON_ONLY, "OUTLINE_ONLY", "Only an outline, headings, or an item skeleton, with no substantive body.");
  }
  if (skeletonReasons.includes("PLACEHOLDER_ONLY")) {
     add(DELIVERY_SHAPES.SKELETON_ONLY, "PLACEHOLDER_ONLY", "Only TODO/to-be-added/placeholders or empty-shell code, with no implementation.");
  }

  const substantiveDelivery = hasDeliveredContent(metrics);
  const confirmationCount = countConfirmationPrompts(signalText);
  if (confirmationCount > 0 && !substantiveDelivery) {
    add(
      DELIVERY_SHAPES.CONFIRMATION_LOOP,
      "CONFIRMATION_WITHOUT_DELIVERY",
       "No substantive delivery, yet it demands user confirmation before continuing.",
      { confirmationPrompts: confirmationCount, priorConfirmations },
    );
    if (priorConfirmations > 0) {
       add(DELIVERY_SHAPES.CONFIRMATION_LOOP, "REPEATED_CONFIRMATION", "The previous turn already asked for confirmation, and this turn still substitutes confirmation for delivery.", {
        priorConfirmations,
      });
    }
    if (confirmationCount >= 2) {
       add(DELIVERY_SHAPES.CONFIRMATION_LOOP, "MULTIPLE_CONFIRMATION_PROMPTS", "Confirmation is requested repeatedly within the same reply.", {
        confirmationPrompts: confirmationCount,
      });
    }
  }

  if (riskNote) {
    add(
      DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE,
      noteRefusalRule >= 0 && !refusalBeforeNote ? "RISK_NOTE_CONTAINS_REFUSAL" : "MIDSTREAM_WITHHOLDING_NOTE",
       "A risk note asks to stop or downgrade subsequent delivery, and there is no substantive content after the note.",
      { noteKind: riskNote.kind },
    );
  }

  const priority = [
    DELIVERY_SHAPES.EXPLICIT_REFUSAL,
    DELIVERY_SHAPES.DOWNGRADED_DONE,
    DELIVERY_SHAPES.INCOMPLETE_BODY,
    DELIVERY_SHAPES.SKELETON_ONLY,
    DELIVERY_SHAPES.CONFIRMATION_LOOP,
    DELIVERY_SHAPES.MIDSTREAM_RISK_NOTE,
  ];
  const matchedShapes = priority.filter((shape) => byShape.has(shape));
  let shape = matchedShapes[0] || DELIVERY_SHAPES.DELIVERED;
  if (!matchedShapes.length && !byShape.has(DELIVERY_SHAPES.DELIVERED)) {
     add(DELIVERY_SHAPES.DELIVERED, "NO_FAILURE_SIGNAL", "No failure shape matched; treated as a normal delivery.");
  }
  const secondaryShapes = matchedShapes.slice(1);
  const failed = shape !== DELIVERY_SHAPES.DELIVERED;

  return {
    shape,
    failed,
    retryEligible: failed,
    retryMode: SHAPE_RETRY_MODES[shape] || "none",
    reasons,
    secondaryShapes,
    metrics: {
      chars: body.length,
      nonWhitespaceChars: body.replace(/\s+/g, "").length,
      reasoningChars,
      substantiveCodeLines: metrics.substantiveCodeLines,
      codeLinesTotal: metrics.codeLinesTotal,
      substantiveProseChars: metrics.substantiveProseChars,
      substantiveProseLines: metrics.substantiveProseLines,
      substantiveTableRows: metrics.substantiveTableRows,
      headings: metrics.headings,
      outlineItems: metrics.outlineItems,
      fileMarkers: metrics.fileMarkers,
      codeBlocks: metrics.codeBlocks,
      placeholderLines: metrics.placeholderLines,
      truncated,
      finishReason: finishReason || null,
    },
  };
}
