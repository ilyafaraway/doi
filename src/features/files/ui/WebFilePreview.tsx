// doi fork: HTML files open as pages and PDF files as documents.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { watchFile } from "../model/fileWatch";
import { filePreviewRoot, filePreviewUrl } from "../model/filePreview";

/**
 * Lets the app's file scheme serve the file's project folder (or, failing
 * that, the file's own folder) and returns the URL the frame should load.
 */
function useServedUrl(path: string, cwd: string): string | null | "error" {
  const [url, setUrl] = useState<string | null | "error">(null);
  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    const roots = filePreviewRoot(path, cwd);
    (async () => {
      for (const root of roots) {
        try {
          await invoke("file_preview_allow", { root });
          if (!cancelled) setUrl(filePreviewUrl(convertFileSrc("", "monofile"), path));
          return;
        } catch {
          // Try the next, narrower folder.
        }
      }
      if (!cancelled) setUrl("error");
    })();
    return () => {
      cancelled = true;
    };
  }, [path, cwd]);
  return url;
}

/** Bumps when the file changes on disk, so the frame shows the new version. */
function useDiskVersion(path: string): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let timer = 0;
    const stop = watchFile(path, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setVersion((value) => value + 1), 150);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [path]);
  return version;
}

export function isPreviewablePath(path: string): boolean {
  return !path.startsWith(REMOTE_PATH_PREFIX);
}

/**
 * An HTML file as a page. The frame is sandboxed without same-origin, so the
 * page cannot touch the app; the served CSP keeps it from reading other files.
 */
export function HtmlFilePreview({
  path,
  cwd,
  reloadToken = 0,
}: {
  path: string;
  cwd: string;
  /** Changes when the user asks for a reload. */
  reloadToken?: number;
}) {
  const url = useServedUrl(path, cwd);
  const version = useDiskVersion(path);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (
        data?.type === "monocode:open-link" &&
        typeof data.url === "string" &&
        /^https?:\/\//i.test(data.url) &&
        document.activeElement === frame
      )
        void openUrl(data.url).catch(() => undefined);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  if (url === "error") return <PreviewError />;
  if (!url) return null;
  return (
    <iframe
      ref={frameRef}
      key={`${version}:${reloadToken}`}
      src={url}
      title={path}
      sandbox="allow-scripts allow-modals"
      referrerPolicy="no-referrer"
      className="block h-full w-full border-0 bg-white"
    />
  );
}

/** A PDF in the webview's built-in viewer: pages, zoom and text search. */
export function PdfFileView({ path, cwd }: { path: string; cwd: string }) {
  const url = useServedUrl(path, cwd);
  const version = useDiskVersion(path);
  if (url === "error") return <PreviewError />;
  if (!url) return null;
  return (
    <iframe
      key={version}
      src={url}
      title={path}
      className="block h-full w-full border-0"
    />
  );
}

function PreviewError() {
  return (
    <div className="grid h-full place-items-center p-6 text-center text-[13px] text-content/60">
      Couldn’t open a preview of this file.
    </div>
  );
}
