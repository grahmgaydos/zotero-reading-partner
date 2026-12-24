// "Send to Claude": puts a passage, with its citation, into whatever
// conversation is open in the Claude desktop app. There's no API for that, so
// this does what the reader would: copy, switch to Claude, press Cmd+V. It
// never presses Return, and never touches the reader's Claude account.
//
// The passage travels by clipboard only, so it doesn't end up in a command
// line or the debug log, and it's still there to paste by hand if the
// automatic paste can't happen.

import { citation, paperTitle } from "./context";

const CLAUDE_BUNDLE_ID = "com.anthropic.claudefordesktop";

export interface Passage {
  text: string;
  pageLabel?: string;
  /** Zero-based position in the PDF, for the link back. */
  pageIndex?: number;
  comment?: string;
  annotationKey?: string;
}

// Runs under osascript, as JavaScript. Waits until Claude is really in front
// before pressing anything, so the paste can't land in another app. Posting
// the key press directly needs only the Accessibility permission; going
// through System Events would need a second one. Prints one word.
const PASTE_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
function run(argv) {
  const id = argv[0];
  const pause = (s) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(s));
  const running = Number($.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).count) > 0;
  const trusted = Boolean($.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true })));
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  try { app.doShellScript("/usr/bin/open -b " + id); } catch (e) { return "missing"; }
  if (!trusted) return "untrusted";
  if (!running) return "launched";
  const inFront = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier) === id;
  for (let i = 0; i < 60 && !inFront(); i++) pause(0.05);
  pause(0.2);
  if (!inFront()) return "timeout";
  for (const down of [true, false]) {
    const key = $.CGEventCreateKeyboardEvent($(), 9, down);
    $.CGEventSetFlags(key, $.kCGEventFlagMaskCommand);
    $.CGEventPost($.kCGHIDEventTap, key);
    pause(0.02);
  }
  return "pasted";
}`;

const PROBLEMS: Record<string, string> = {
  untrusted:
    "Copied. Press Cmd+V in Claude for now. To have it pasted for you, turn on Zotero in " +
    "System Settings → Privacy & Security → Accessibility.",
  launched: "Copied. Claude is starting up; press Cmd+V once your conversation is open.",
  timeout: "Copied, but Claude didn't come to the front. Press Cmd+V there.",
  missing: "Copied, but the Claude desktop app wasn't found.",
  failed: "Copied, but the automatic paste failed. Press Cmd+V in Claude.",
  unsupported: "Copied. Pasting for you only works on a Mac; paste it into Claude yourself.",
};

export function formatPassage(attachment: any, p: Passage): string {
  const cite = citation(attachment);
  const where = [cite, p.pageLabel && `p. ${p.pageLabel}`].filter(Boolean).join(", ");
  const quote = p.text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const lines = [quote, "", `From "${paperTitle(attachment)}"${where ? ` (${where})` : ""}`];
  if (p.comment?.trim()) lines.push(`My comment on it: ${p.comment.trim()}`);
  // The key lets Claude's Zotero connector fetch the rest of the paper.
  lines.push(`Zotero item ${(attachment.parentItem ?? attachment).key}: ${readerLink(attachment, p)}`);
  return `${lines.join("\n")}\n\n`;
}

function readerLink(attachment: any, p: Passage): string {
  const library = Zotero.Libraries.get(attachment.libraryID);
  const root = library?.libraryType === "group" ? `groups/${library.groupID}` : "library";
  const query = [
    p.pageIndex !== undefined && `page=${p.pageIndex + 1}`,
    p.annotationKey && `annotation=${p.annotationKey}`,
  ].filter(Boolean);
  return `zotero://open-pdf/${root}/items/${attachment.key}${query.length ? `?${query.join("&")}` : ""}`;
}

let sending = false;

export async function sendToClaude(attachment: any, passage: Passage): Promise<void> {
  // A second click mid-send would paste the passage twice.
  if (sending) return;
  sending = true;
  try {
    Zotero.Utilities.Internal.copyTextToClipboard(formatPassage(attachment, passage));
    const result = Zotero.isMac ? await paste() : "unsupported";
    if (result !== "pasted") notify(PROBLEMS[result] ?? PROBLEMS.failed);
  } finally {
    sending = false;
  }
}

async function paste(): Promise<string> {
  try {
    const out = await Zotero.Utilities.Internal.subprocess("/usr/bin/osascript", [
      "-l", "JavaScript", "-e", PASTE_SCRIPT, CLAUDE_BUNDLE_ID,
    ]);
    return String(out).trim();
  } catch (e: any) {
    Zotero.debug(`[Reading Partner] paste into Claude failed: ${e?.message || e}`);
    return "failed";
  }
}

function notify(message: string): void {
  const win = new Zotero.ProgressWindow({ closeOnClick: true });
  win.changeHeadline("Send to Claude");
  win.addDescription(message);
  win.show();
  win.startCloseTimer(10000);
}
