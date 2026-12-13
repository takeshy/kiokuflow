import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, X } from "lucide-react";
import { getCachedFile, setCachedFile } from "~/services/indexeddb-cache";
import { parseFrontmatter } from "~/components/editor/FrontmatterEditor";
import { bytesToBase64, base64ToBytes, guessMimeType } from "~/utils/media-utils";
import { extractMarkdownSubpath, parseEmbedSpec } from "~/utils/wiki-subpath";
import { resolveWikiTarget } from "~/utils/wiki-links";
import { parseCanvas } from "~/utils/canvas-data";
import { watchPreviewDependencies } from "~/components/ide/editors/html-preview-events";
import { isEncryptedFile } from "~/services/crypto-core";
import type { FileListItem } from "~/contexts/EditorContext";
import type { TranslationStrings } from "~/i18n/translations";

const LazyGfmPreview = lazy(() => import("~/components/ide/GfmMarkdownPreview"));

type MediaKind = "image" | "audio" | "video" | "pdf";

function mediaKind(name: string): MediaKind | null {
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(name)) return "image";
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(name)) return "audio";
  if (/\.(mp4|webm|ogv|mov|m4v)$/i.test(name)) return "video";
  if (/\.pdf$/i.test(name)) return "pdf";
  return null;
}

function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

function useFileVersion(id: string) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const ids = new Set([id]);
    return watchPreviewDependencies(window, () => ids, () => setVersion(value => value + 1));
  }, [id]);
  return version;
}

/** Load a binary file from cache (or fetch+cache) and expose a blob URL. */
function useFileBlobUrl(file: FileListItem): string | null {
  const version = useFileVersion(file.id);
  const [src, setSrc] = useState<string | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const setBlob = (buf: ArrayBuffer) => {
      const blob = new Blob([buf], { type: guessMimeType(file.name) });
      const url = URL.createObjectURL(blob);
      if (cancelled) {
        URL.revokeObjectURL(url);
        return;
      }
      blobUrlRef.current = url;
      setSrc(url);
    };
    (async () => {
      const cached = await getCachedFile(file.id);
      if (cancelled) return;
      if (cached?.encoding === "base64" && cached.content) {
        setBlob(base64ToBytes(cached.content).buffer as ArrayBuffer);
        return;
      }
      try {
        const res = await fetch(`/api/drive/files?action=raw&fileId=${encodeURIComponent(file.id)}`);
        if (cancelled || !res.ok) return;
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        await setCachedFile({
          fileId: file.id,
          content: bytesToBase64(new Uint8Array(buf)),
          md5Checksum: "",
          modifiedTime: new Date().toISOString(),
          cachedAt: Date.now(),
          fileName: file.path || file.name,
          encoding: "base64",
        });
        setBlob(buf);
      } catch {
        // offline, no cache — leave src null
      }
    })();
    return () => {
      cancelled = true;
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [file.id, file.name, file.path, version]);

  return src;
}

function EmbeddedMedia({
  file,
  kind,
  page,
  width,
  height,
}: {
  file: FileListItem;
  kind: MediaKind;
  page?: number;
  width?: number;
  height?: number;
}) {
  const src = useFileBlobUrl(file);
  const [previewOpen, setPreviewOpen] = useState(false);
  const navigate = () => {
    window.dispatchEvent(
      new CustomEvent("plugin-select-file", {
        detail: { fileId: file.id, fileName: file.path || file.name, mimeType: guessMimeType(file.name) },
      }),
    );
  };
  if (!src) return <span>…</span>;
  if (kind === "image") {
    return (
      <>
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="inline-block max-w-full cursor-zoom-in rounded p-0 text-left"
          title={file.path || file.name}
        >
          <img
            src={src}
            width={width}
            height={height}
            alt={file.name}
            className="max-h-64 max-w-full rounded-md object-contain"
          />
        </button>
        {previewOpen && (
          <ImagePreviewModal
            src={src}
            fileName={file.path || file.name}
            onNavigate={() => {
              navigate();
              setPreviewOpen(false);
            }}
            onClose={() => setPreviewOpen(false)}
          />
        )}
      </>
    );
  }
  if (kind === "audio") {
    return <audio src={src} controls />;
  }
  if (kind === "video") {
    return <video src={src} controls width={width} height={height} />;
  }
  // pdf
  return (
    <iframe
      src={page ? `${src}#page=${page}` : src}
      title={file.name}
      width={width ?? "100%"}
      height={height ?? 480}
      style={{ border: 0 }}
    />
  );
}

function ImagePreviewModal({
  src,
  fileName,
  onNavigate,
  onClose,
}: {
  src: string;
  fileName: string;
  onNavigate: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const displayName = fileName.includes("/") ? fileName.slice(fileName.lastIndexOf("/") + 1) : fileName;

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-lg border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2 dark:border-gray-700">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-800 dark:text-gray-200">
            {displayName}
          </span>
          <button
            type="button"
            onClick={onNavigate}
            className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
            title="Open"
          >
            <ExternalLink size={16} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <img src={src} alt={displayName} className="mx-auto max-h-[70vh] max-w-full rounded-md object-contain" />
        </div>
      </div>
    </div>,
    document.body,
  );
}

type EmbedNavigation = {
  trail?: string[];
  onWikiLinkClick?: (fileId: string, fileName: string, heading?: string) => void;
};

function CanvasPreview({ content, name }: { content: string; name: string }) {
  const { nodes, edges } = parseCanvas(content);
  if (!nodes.length) return <span>{name}</span>;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const left = Math.min(...nodes.map(n => n.x)) - 16;
  const top = Math.min(...nodes.map(n => n.y)) - 16;
  const width = Math.max(...nodes.map(n => n.x + n.width)) - left + 16;
  const height = Math.max(...nodes.map(n => n.y + n.height)) - top + 16;
  return (
    <svg viewBox={`${left} ${top} ${width} ${height}`} className="max-h-72 w-full" role="img" aria-label={name}>
      {edges.map(edge => {
        const a = byId.get(edge.fromNode), b = byId.get(edge.toNode);
        return a && b && <line key={edge.id} stroke="#64748b" strokeWidth={3}
          x1={a.x + a.width / 2} y1={a.y + a.height / 2} x2={b.x + b.width / 2} y2={b.y + b.height / 2} />;
      })}
      {nodes.map(node => (
        <g key={node.id}>
          <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={6} stroke="#64748b" fill={node.type === "group" ? "none" : "#f8fafc"} />
          <text x={node.x + 8} y={node.y + 24} fill="#334155">
            {(node.label || node.text || node.file || node.url || "").slice(0, Math.max(0, Math.floor(node.width / 16) - 1))}
          </text>
        </g>
      ))}
    </svg>
  );
}

function EmbeddedNote({ file, fileList, subpath, trail = [], onWikiLinkClick }: EmbedNavigation & {
  file: FileListItem; fileList: FileListItem[]; subpath?: string;
}) {
  const [body, setBody] = useState<string | null>(null);
  const version = useFileVersion(file.id);
  const canvas = /\.canvas$/i.test(file.name);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      const cached = await getCachedFile(file.id);
      if (signal.aborted) return;
      let text = cached?.content;
      if (text == null && !file.id.startsWith("new:") && navigator.onLine) {
        const response = await fetch(`/api/drive/files?action=read&fileId=${encodeURIComponent(file.id)}`, { signal });
        if (response.ok) text = (await response.json()).content;
      }
      if (signal.aborted) return;
      if (typeof text !== "string" || isEncryptedFile(text)) return setBody("");
      setBody(canvas ? text : extractMarkdownSubpath(parseFrontmatter(text).body, subpath));
    })().catch(() => { if (!signal.aborted) setBody(""); });
    return () => controller.abort();
  }, [file.id, subpath, canvas, version]);

  if (body === null) return <span>…</span>;
  if (!body) return <span>{file.name}</span>;
  if (canvas) return <CanvasPreview content={body} name={file.name} />;
  return (
    <div className="prose prose-sm max-w-none rounded border border-gray-200 bg-white text-gray-900 p-3">
      <Suspense fallback={<span>…</span>}>
        <LazyGfmPreview content={body} fileList={fileList} currentFilePath={file.path}
          embedTrail={[...trail, file.id]} onWikiLinkClick={onWikiLinkClick} />
      </Suspense>
    </div>
  );
}

/**
 * Inline renderer for an internal embed (`![[spec]]`) used by wysimark-lite's
 * renderInternalEmbed hook. Resolves the spec to a cached file and renders the
 * appropriate media (image/audio/video/pdf) or the markdown body for notes.
 */
export function WikiEmbed({
  spec,
  fileList,
  t,
  trail = [],
  onWikiLinkClick,
}: EmbedNavigation & {
  spec: string;
  fileList: FileListItem[];
  t: (key: keyof TranslationStrings) => string;
}) {
  const { target, subpath, width, height, page } = parseEmbedSpec(spec);
  const file = resolveWikiTarget(fileList, target);

  if (!file) {
    return <span style={{ fontStyle: "italic" }}>{t(file === null ? "wikiPreview.ambiguous" : "wikiPreview.notFound")}</span>;
  }
  const kind = mediaKind(file.name);
  if (kind) {
    return <EmbeddedMedia key={file.id} file={file} kind={kind} page={page} width={width} height={height} />;
  }
  if (isMarkdownName(file.name) || /\.canvas$/i.test(file.name)) {
    if (trail.length >= 3 || trail.includes(file.id)) return <span>{file.name}</span>;
    return <EmbeddedNote key={file.id} file={file} fileList={fileList} subpath={subpath}
      trail={trail} onWikiLinkClick={onWikiLinkClick} />;
  }
  return <span>{file.name}</span>;
}
