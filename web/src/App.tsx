import { useCallback, useEffect, useRef, useState } from 'react';
import type { FsNode, Me, SpaceView, UserInfo } from '../../api/src/types';
import { api, AuthError, uploadFile } from './api';
import { getAccessToken, handleRedirect, isLoggedIn, login, logout } from './auth';
import { FileDetails, type DetailsTab } from './components/FileDetails';
import { FolderView } from './components/FolderView';
import { IconClose, IconFolder, IconLogout, IconMenu, IconPlus, IconSearch, IconUser, IconUsers } from './components/Icons';
import { MoveDialog } from './components/MoveDialog';
import { Preview } from './components/Preview';
import { PublicPage } from './components/PublicPage';
import { SearchView } from './components/SearchView';
import { SpaceSettings } from './components/SpaceSettings';
import { TrashView } from './components/TrashView';
import { Uploads, type UploadItem } from './components/Uploads';
import { getConfig, loadConfig } from './config';
import { initLog, logView } from './wakalabo-log';

type Phase = { name: 'loading' } | { name: 'login' } | { name: 'ready' } | { name: 'public'; token: string } | { name: 'error'; message: string };

export function App() {
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  const toLogin = useCallback(() => setPhase({ name: 'login' }), []);

  useEffect(() => {
    (async () => {
      try {
        await loadConfig();
        // 共有リンク (/s/<トークン>) はログインなしで開く
        const m = location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)$/);
        if (m) return setPhase({ name: 'public', token: m[1]! });
        handleRedirect();
        setPhase(isLoggedIn() ? { name: 'ready' } : { name: 'login' });
      } catch (e) {
        setPhase({ name: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    })();
  }, []);

  if (phase.name === 'loading') return <div className="center muted">読み込み中…</div>;
  if (phase.name === 'public') return <PublicPage token={phase.token} />;
  if (phase.name === 'error') {
    return (
      <div className="center">
        <p className="error-text">{phase.message}</p>
        <button className="btn" onClick={() => location.reload()}>再読み込み</button>
      </div>
    );
  }
  if (phase.name === 'login') {
    return (
      <div className="center login">
        <img src="/icon.svg" alt="" width={72} height={72} />
        <h1>W-share</h1>
        <p className="muted">wakalabo のファイル共有</p>
        <button className="btn btn-primary btn-wide" onClick={() => login()}>W-SSO でログイン</button>
      </div>
    );
  }
  return <Main onAuthError={toLogin} />;
}

/** いま開いている場所。URL (?f= / ?trash= / ?q=) と対応させ、ブラウザの戻るで戻れるようにする */
export type Loc = { kind: 'folder'; id: string } | { kind: 'trash'; spaceId: string } | { kind: 'search'; q: string };

function locFromUrl(fallback: string): Loc {
  const p = new URLSearchParams(location.search);
  if (p.get('trash')) return { kind: 'trash', spaceId: p.get('trash')! };
  if (p.get('q')) return { kind: 'search', q: p.get('q')! };
  return { kind: 'folder', id: p.get('f') || fallback };
}

function urlOf(loc: Loc): string {
  if (loc.kind === 'trash') return `/?trash=${encodeURIComponent(loc.spaceId)}`;
  if (loc.kind === 'search') return `/?q=${encodeURIComponent(loc.q)}`;
  return loc.id.startsWith('me-') ? '/' : `/?f=${encodeURIComponent(loc.id)}`;
}

/** 画面の部品に渡す共通のもの */
export interface Shared {
  me: Me;
  users: UserInfo[];
  spaces: SpaceView[];
  go: (loc: Loc) => void;
  toast: (text: string, error?: boolean) => void;
  handleError: (e: unknown) => void;
  /** フォルダの中身などを読み直させる */
  refresh: () => void;
  version: number;
  reloadSpaces: () => Promise<SpaceView[] | undefined>;
  upload: (files: File[], target: { parentId: string }, replace?: Map<string, string>) => void;
  preview: (node: FsNode, siblings?: FsNode[]) => void;
  details: (node: FsNode, tab?: DetailsTab) => void;
  move: (node: FsNode) => void;
  editSpace: (space: SpaceView | null) => void;
  /** 開いているフォルダのスペース (左メニューで光らせる) */
  setActiveSpace: (id: string) => void;
}

function Main({ onAuthError }: { onAuthError: () => void }) {
  const [me, setMe] = useState<Me | null>(null);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [spaces, setSpaces] = useState<SpaceView[] | null>(null);
  const [loc, setLoc] = useState<Loc | null>(null);
  const [version, setVersion] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [previewing, setPreviewing] = useState<{ node: FsNode; list: FsNode[] } | null>(null);
  const [detailsOf, setDetailsOf] = useState<{ node: FsNode; tab: DetailsTab } | null>(null);
  const [moving, setMoving] = useState<FsNode | null>(null);
  const [spaceEdit, setSpaceEdit] = useState<{ space: SpaceView | null } | null>(null);
  const [searchText, setSearchText] = useState('');
  const [folderSpace, setFolderSpace] = useState('');
  const aborts = useRef(new Map<string, AbortController>());

  useEffect(() => initLog({ url: getConfig().logUrl, app: 'w-share', getToken: getAccessToken }), []);

  const toast = useCallback((text: string, error = false) => {
    setToastMsg({ text, error });
    window.setTimeout(() => setToastMsg((t) => (t?.text === text ? null : t)), 4000);
  }, []);
  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof AuthError) return onAuthError();
      toast(e instanceof Error ? e.message : String(e), true);
    },
    [onAuthError, toast],
  );
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const reloadSpaces = useCallback(async () => {
    try {
      const s = await api.spaces();
      setSpaces(s);
      return s;
    } catch (e) {
      handleError(e);
    }
  }, [handleError]);

  useEffect(() => {
    (async () => {
      try {
        const [m, u, s] = await Promise.all([api.me(), api.users(), api.spaces()]);
        setMe(m);
        setUsers(u);
        setSpaces(s);
        const l = locFromUrl(s[0]!.id);
        setLoc(l);
        if (l.kind === 'search') setSearchText(l.q);
      } catch (e) {
        handleError(e);
      }
    })();
  }, [handleError]);

  useEffect(() => {
    const onPop = () => spaces && setLoc(locFromUrl(spaces[0]!.id));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [spaces]);

  useEffect(() => {
    if (loc) logView(loc.kind === 'folder' ? 'フォルダ' : loc.kind === 'trash' ? 'ごみ箱' : '検索');
  }, [loc]);

  const go = useCallback((l: Loc) => {
    if (urlOf(l) !== location.pathname + location.search) history.pushState(null, '', urlOf(l));
    setLoc(l);
    setDrawer(false);
    if (l.kind !== 'search') setSearchText('');
    window.scrollTo({ top: 0 });
  }, []);

  // ---------- アップロード (同時に 3 つまで) ----------
  const queue = useRef<{ item: UploadItem; file: File; target: { parentId: string; replaceId?: string } }[]>([]);
  const running = useRef(0);
  const patch = (id: string, p: Partial<UploadItem>) => setUploads((list) => list.map((u) => (u.id === id ? { ...u, ...p } : u)));

  const pump = useCallback(() => {
    while (running.current < 3 && queue.current.length) {
      const job = queue.current.shift()!;
      running.current++;
      const ctrl = new AbortController();
      aborts.current.set(job.item.id, ctrl);
      patch(job.item.id, { status: 'uploading' });
      let last = 0;
      uploadFile(
        job.file,
        job.target,
        (r) => {
          // 再描画を減らす (1% 刻み)
          if (r - last >= 0.01 || r === 1) {
            last = r;
            patch(job.item.id, { progress: r });
          }
        },
        ctrl.signal,
      )
        .then((node) => {
          patch(job.item.id, { status: 'done', progress: 1, name: node.name });
          refresh();
        })
        .catch((e: Error) => {
          if (e instanceof AuthError) onAuthError();
          patch(job.item.id, { status: e.name === 'AbortError' ? 'canceled' : 'error', error: e.message });
        })
        .finally(() => {
          running.current--;
          aborts.current.delete(job.item.id);
          pump();
        });
    }
  }, [refresh, onAuthError]);

  const upload = useCallback(
    (files: File[], target: { parentId: string }, replace?: Map<string, string>) => {
      const items = files.map((file) => {
        const replaceId = replace?.get(file.name);
        const item: UploadItem = {
          id: `${Date.now()}-${Math.random()}`,
          name: file.name,
          size: file.size,
          progress: 0,
          status: 'waiting',
          replace: !!replaceId,
        };
        queue.current.push({ item, file, target: { ...target, replaceId } });
        return item;
      });
      setUploads((list) => [...list.filter((u) => u.status === 'uploading' || u.status === 'waiting'), ...items]);
      pump();
    },
    [pump],
  );

  // アップロード中にページを閉じようとしたら確かめる
  useEffect(() => {
    const busy = uploads.some((u) => u.status === 'uploading' || u.status === 'waiting');
    if (!busy) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [uploads]);

  if (!me || !spaces || !loc) return <div className="center muted">読み込み中…</div>;

  const shared: Shared = {
    me,
    users,
    spaces,
    go,
    toast,
    handleError,
    refresh,
    version,
    reloadSpaces,
    upload,
    preview: (node, list) => setPreviewing({ node, list: (list ?? [node]).filter((n) => n.type === 'file') }),
    details: (node, tab = 'info') => setDetailsOf({ node, tab }),
    move: setMoving,
    editSpace: (space) => setSpaceEdit({ space }),
    setActiveSpace: setFolderSpace,
  };

  const personal = spaces.find((s) => s.kind === 'personal')!;
  const sharedSpaces = spaces.filter((s) => s.kind === 'shared');
  const activeSpace = loc.kind === 'trash' ? loc.spaceId : loc.kind === 'folder' ? (spaces.some((s) => s.id === loc.id) ? loc.id : folderSpace) : '';
  const submitSearch = () => searchText.trim() && go({ kind: 'search', q: searchText.trim() });

  const searchBox = (
    <form
      className="search-box"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submitSearch();
      }}
    >
      <IconSearch size={18} />
      <input
        type="search"
        placeholder="ファイル名で検索"
        aria-label="ファイル名で検索"
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
      />
    </form>
  );

  return (
    <div className="shell">
      {/* スマホの上のバー */}
      <header className="topbar phone-only">
        <button className="btn-icon" aria-label="メニュー" onClick={() => setDrawer(true)}>
          <IconMenu />
        </button>
        <div className="topbar-title">
          <img src="/icon.svg" alt="" width={26} height={26} />
          <strong>W-share</strong>
        </div>
        <span className="topbar-spacer" />
      </header>
      <div className="phone-only phone-search">{searchBox}</div>

      {drawer && <div className="drawer-backdrop" onClick={() => setDrawer(false)} />}
      <aside className={`sidebar${drawer ? ' open' : ''}`}>
        <div className="brand">
          <img src="/icon.svg" alt="" width={34} height={34} />
          <div className="brand-text">
            <strong>W-share</strong>
            <span className="muted small">wakalabo のファイル共有</span>
          </div>
          <button className="btn-icon phone-only drawer-close" aria-label="閉じる" onClick={() => setDrawer(false)}>
            <IconClose />
          </button>
        </div>
        <div className="pc-only">{searchBox}</div>
        <nav className="side-nav" aria-label="スペース">
          <button className={activeSpace === personal.id ? 'active' : ''} onClick={() => go({ kind: 'folder', id: personal.id })}>
            <IconUser />
            <span className="grow">マイファイル</span>
          </button>
        </nav>
        <div className="side-section">
          <div className="side-label">
            <span>共有フォルダ</span>
            <button className="btn-icon btn-icon-s" aria-label="共有フォルダを作る" title="共有フォルダを作る" onClick={() => setSpaceEdit({ space: null })}>
              <IconPlus size={18} />
            </button>
          </div>
          <nav className="side-nav" aria-label="共有フォルダ">
            {sharedSpaces.map((s) => (
              <button key={s.id} className={activeSpace === s.id ? 'active' : ''} onClick={() => go({ kind: 'folder', id: s.id })}>
                <IconUsers />
                <span className="grow ellipsis">{s.name}</span>
              </button>
            ))}
            {!sharedSpaces.length && (
              <button className="side-empty" onClick={() => setSpaceEdit({ space: null })}>
                <IconFolder />
                <span className="grow">共有フォルダを作る</span>
              </button>
            )}
          </nav>
        </div>
        <div className="side-foot">
          <div className="me-line small muted ellipsis" title={me.email}>
            {me.name || me.email}
            {me.isAdmin && <span className="chip">管理者</span>}
          </div>
          <div className="side-nav">
            <button onClick={() => logout()}>
              <IconLogout />
              <span>ログアウト</span>
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        {loc.kind === 'folder' && <FolderView key={loc.id} id={loc.id} {...shared} />}
        {loc.kind === 'trash' && <TrashView key={loc.spaceId} spaceId={loc.spaceId} {...shared} />}
        {loc.kind === 'search' && <SearchView key={loc.q} q={loc.q} {...shared} />}
      </main>

      <Uploads
        items={uploads}
        onCancel={(id) => {
          const waiting = queue.current.findIndex((j) => j.item.id === id);
          if (waiting >= 0) {
            queue.current.splice(waiting, 1);
            patch(id, { status: 'canceled' });
          } else aborts.current.get(id)?.abort();
        }}
        onClear={() => setUploads((list) => list.filter((u) => u.status === 'uploading' || u.status === 'waiting'))}
      />

      {previewing && (
        <Preview
          node={previewing.node}
          list={previewing.list}
          onChange={(node) => setPreviewing({ ...previewing, node })}
          onClose={() => setPreviewing(null)}
          onDetails={(node) => setDetailsOf({ node, tab: 'info' })}
          handleError={handleError}
        />
      )}
      {detailsOf && <FileDetails node={detailsOf.node} tab={detailsOf.tab} onClose={() => setDetailsOf(null)} {...shared} />}
      {moving && <MoveDialog node={moving} onClose={() => setMoving(null)} {...shared} />}
      {spaceEdit && <SpaceSettings space={spaceEdit.space} onClose={() => setSpaceEdit(null)} {...shared} />}
      {toastMsg && (
        <div className={`toast${toastMsg.error ? ' toast-error' : ''}`} role="status">
          {toastMsg.text}
        </div>
      )}
    </div>
  );
}
