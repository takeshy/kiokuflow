/**
 * Consent screen of the MCP server. The user picks the one folder that an AI
 * app may use, and whether it may change files there.
 */
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/auth.mcp.authorize";
import { resolveLanguage } from "~/i18n/resolve-language";
import { getValidTokens } from "~/services/google-auth.server";
import { issueCode, mcpOrigin, OAuthError, readAuthorizationRequest, redirectBack, requireMcpHost } from "~/services/mcp-server/oauth.server";
import { addConnection } from "~/services/mcp-server/connections.server";
import { normalizeSharedFolder } from "~/services/mcp-server/files.server";
import { getTokens, type SessionTokens } from "~/services/session.server";
import { getFileListFromMeta } from "~/services/sync-meta.server";

const STRINGS = {
  en: {
    title: "Connect an AI app", problem: "This connection cannot continue",
    asks: "wants to use files in your kiokuflow workspace.",
    unverified: "The app chose this name itself. After you allow it, you return to:",
    account: "Your account", folder: "Folder to share",
    folderHelp: "The app sees every file in this folder and its subfolders, and nothing outside it. You can type the name of a new folder.",
    folderError: "Enter a folder name. Folders that kiokuflow uses itself, such as history and trash, cannot be shared.",
    access: "What it may do", read: "Read only", write: "Read, create and edit",
    writeHelp: "It cannot delete, rename or publish files.",
    warning: "Text in these files goes to the AI service you connect.",
    end: "You can disconnect the app later in kiokuflow, under Settings > MCP.",
    allow: "Allow", deny: "Cancel",
  },
  ja: {
    title: "AIアプリをつなぐ", problem: "この接続は続けられません",
    asks: "が、あなたのkiokuflowのファイルを使おうとしています。",
    unverified: "この名前はアプリが自分で付けたものです。許可すると、次の場所に戻ります。",
    account: "アカウント", folder: "見せるフォルダー",
    folderHelp: "アプリが見られるのは、このフォルダーとその中のフォルダーのファイルだけです。新しいフォルダーの名前も入力できます。",
    folderError: "フォルダーの名前を入力してください。historyやtrashなど、kiokuflowが使うフォルダーは選べません。",
    access: "できること", read: "読むだけ", write: "読む、作る、書き換える",
    writeHelp: "ファイルの削除、名前の変更、公開はできません。",
    warning: "ファイルの内容は、つないだAIサービスに送られます。",
    end: "あとで切断するには、kiokuflowの設定の「MCP」を開きます。",
    allow: "許可する", deny: "やめる",
  },
} as const;

export function headers() {
  return { "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" };
}

function signIn(request: Request, headers?: HeadersInit) {
  const { pathname, search } = new URL(request.url);
  return redirect(`/auth/google?${new URLSearchParams({ returnTo: pathname + search })}`, { headers });
}

async function requireDrive(request: Request): Promise<{ tokens: SessionTokens; setCookieHeader?: string }> {
  const tokens = await getTokens(request);
  if (!tokens?.refreshToken || !tokens.rootFolderId) throw signIn(request);
  try {
    return await getValidTokens(request, tokens);
  } catch (error) {
    if (!(error instanceof Response) || error.status !== 401) throw error;
    const cookie = error.headers.get("Set-Cookie");
    throw signIn(request, cookie ? { "Set-Cookie": cookie } : undefined);
  }
}

const languageOf = (request: Request) => resolveLanguage(null, request.headers.get("Accept-Language"));

function readRequest(request: Request) {
  requireMcpHost(request);
  try {
    return { authorization: readAuthorizationRequest(new URL(request.url).searchParams) };
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    return { problem: error.message };
  }
}

export async function loader({ request }: Route.LoaderArgs) {
  const lang = languageOf(request);
  const { authorization, problem } = readRequest(request);
  if (!authorization) return Response.json({ lang, problem }, { status: 400 });
  const { tokens, setCookieHeader } = await requireDrive(request);
  const { files } = await getFileListFromMeta(tokens.accessToken, tokens.rootFolderId);
  const folders = new Set<string>();
  for (const { name } of files) {
    for (let end = name.lastIndexOf("/"); end > 0; end = name.lastIndexOf("/", end - 1)) {
      const folder = name.slice(0, end);
      if (normalizeSharedFolder(folder) === folder) folders.add(folder);
    }
  }
  const back = new URL(authorization.redirectUri);
  return Response.json({
    lang, clientName: authorization.clientName, returnsTo: back.host, email: tokens.email, wantsWrite: authorization.wantsWrite,
    folders: [...folders].sort((a, b) => a.localeCompare(b)), folderError: new URL(request.url).searchParams.has("folder_error"),
  }, setCookieHeader ? { headers: { "Set-Cookie": setCookieHeader } } : undefined);
}

export async function action({ request }: Route.ActionArgs) {
  if (request.headers.get("origin") !== mcpOrigin()) throw new Response("Forbidden", { status: 403 });
  const { authorization, problem } = readRequest(request);
  if (!authorization) throw new Response(problem, { status: 400 });
  const form = await request.formData();
  if (form.get("decision") !== "allow") return redirect(redirectBack(authorization, { error: "access_denied" }), 303);
  const { tokens, setCookieHeader } = await requireDrive(request);
  const headers = setCookieHeader ? { "Set-Cookie": setCookieHeader } : undefined;
  const folder = normalizeSharedFolder(form.get("folder"));
  if (!folder) {
    const again = new URL(request.url);
    again.searchParams.set("folder_error", "1");
    return redirect(again.pathname + again.search, { status: 303, headers });
  }
  const write = authorization.wantsWrite && form.get("access") === "write";
  const connectionId = await addConnection(tokens.accessToken, tokens.rootFolderId, {
    clientName: authorization.clientName, host: new URL(authorization.redirectUri).host, folder, write,
  });
  const code = issueCode(authorization, {
    connectionId, googleRefreshToken: tokens.refreshToken, rootFolderId: tokens.rootFolderId, folder, write,
  });
  return redirect(redirectBack(authorization, { code }), { status: 303, headers });
}

type Data = { lang: "en" | "ja"; problem: string } | {
  lang: "en" | "ja"; problem?: undefined; clientName: string; returnsTo: string; email?: string;
  wantsWrite: boolean; folders: string[]; folderError: boolean;
};

export default function AuthorizeMcp() {
  const data = useLoaderData() as Data;
  const s = STRINGS[data.lang];
  const muted = "text-sm leading-6 text-gray-600 dark:text-gray-400";
  const heading = "block text-sm font-semibold text-gray-900 dark:text-gray-100";
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-5 py-10 dark:bg-gray-950">
      <section className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-7 dark:border-gray-700 dark:bg-gray-900">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{data.problem ? s.problem : s.title}</h1>
        {data.problem ? <p className={`mt-3 ${muted}`}>{data.problem}</p> : !("folders" in data) ? null : (
          <>
            <p className="mt-4 break-words text-gray-900 dark:text-gray-100"><strong>{data.clientName}</strong> {s.asks}</p>
            <p className={`mt-2 ${muted}`}>{s.unverified} <strong className="break-all">{data.returnsTo}</strong></p>
            {data.email && <p className={`mt-2 ${muted}`}>{s.account}: {data.email}</p>}
            {/* A plain form: the answer leaves this site for the app's address. */}
            <form method="post" className="mt-6 space-y-6">
              <div>
                <label htmlFor="folder" className={heading}>{s.folder}</label>
                <input id="folder" name="folder" list="folders" maxLength={500} autoComplete="off" autoFocus
                  aria-describedby="folder-help" aria-invalid={data.folderError || undefined}
                  className="mt-2 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100" />
                <datalist id="folders">{data.folders.map((folder) => <option key={folder} value={folder} />)}</datalist>
                {data.folderError && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{s.folderError}</p>}
                <p id="folder-help" className={`mt-2 ${muted}`}>{s.folderHelp}</p>
              </div>
              <fieldset>
                <legend className={heading}>{s.access}</legend>
                <label className="mt-2 flex items-center gap-2 text-gray-900 dark:text-gray-100"><input type="radio" name="access" value="read" defaultChecked />{s.read}</label>
                {data.wantsWrite && <label className="mt-2 flex items-center gap-2 text-gray-900 dark:text-gray-100"><input type="radio" name="access" value="write" />{s.write}</label>}
                {data.wantsWrite && <p className={`mt-1 ${muted}`}>{s.writeHelp}</p>}
              </fieldset>
              <p className={muted}>{s.warning} {s.end}</p>
              <div className="flex gap-3">
                <button type="submit" name="decision" value="allow" className="flex-1 rounded-lg bg-blue-600 px-4 py-2.5 font-semibold text-white hover:bg-blue-700">{s.allow}</button>
                <button type="submit" name="decision" value="deny" className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-100 dark:hover:bg-gray-800">{s.deny}</button>
              </div>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
