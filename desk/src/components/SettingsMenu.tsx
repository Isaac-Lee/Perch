import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus, Settings } from "lucide-react";
import type { AgentKind } from "../lib/types";
import { THEMES, sameFolder, loadNotify, saveNotify, useStored, type NewPaneDefaults, type ThemeId } from "../lib/uiSettings";
import { isTauri, hermesStatus, hermesConnect, hermesDisconnect, hermesGatewayStop, type HermesStatus } from "../lib/backend";
import { useDismiss } from "../lib/useDismiss";
import { FONT_CHOICES, clampSize, typedSize, type TermSettings } from "../lib/termSettings";

const CUSTOM = "__custom";
const AGENT_CHOICES: [AgentKind, string][] = [["hermes", "Hermes"], ["opencode", "OpenCode"], ["omp", "Oh My Pi"], ["shell", "Shell"]];

function SizeStepper({ value, onSize }: { value: number; onSize: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // text being typed; null = show the current size
  const step = (n: number) => { setDraft(null); onSize(clampSize(n)); };
  const commit = () => {
    if (draft === null) return;
    const n = typedSize(draft, true);
    if (n !== null) onSize(n);
    setDraft(null);
  };
  return (
    <div className="stepper">
      <button aria-label="Decrease" onClick={() => step(value - 1)}><Minus size={14} strokeWidth={1.5} /></button>
      <input type="number" aria-label="Font size" min={10} max={24} value={draft ?? value} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
        onChange={(e) => { setDraft(e.target.value); const n = typedSize(e.target.value); if (n !== null) onSize(n); }} />
      <button aria-label="Increase" onClick={() => step(value + 1)}><Plus size={14} strokeWidth={1.5} /></button>
    </div>
  );
}

export default function SettingsMenu({ theme, onTheme, value, onChange, pane, onPane, folders, restorePanes, onRestorePanes }: {
  theme: ThemeId; onTheme: (t: ThemeId) => void; value: TermSettings; onChange: (s: TermSettings) => void; pane: NewPaneDefaults; onPane: (v: NewPaneDefaults) => void; folders: string[]; restorePanes: boolean; onRestorePanes: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const notify = useStored("perch.notify", loadNotify);
  const close = useCallback(() => setOpen(false), []);
  const [hermes, setHermes] = useState<HermesStatus | null>(null);
  const [error, setError] = useState("");
  const [restart, setRestart] = useState<"" | "ask" | "busy" | "done">("");
  const hermesCall = (f: () => Promise<HermesStatus>, changed = false) => {
    setError("");
    f().then((s) => { setHermes(s); if (changed || s.autoUpdated) setRestart("ask"); }, (e) => setError(String(e)));
  };
  useEffect(() => {
    if (!open) { setRestart(""); return; }
    if (isTauri) hermesCall(hermesStatus);
  }, [open]);
  useDismiss(ref, open, close);
  const preset = FONT_CHOICES.includes(value.fontFamily);
  const folderListed = folders.some((x) => sameFolder(x, pane.cwd));
  const [customFont, setCustomFont] = useState(false);
  const [customFolder, setCustomFolder] = useState(false);
  // `value` and `pane` follow other windows, so an unlisted one counts as custom at every render
  const showCustomFont = customFont || !preset;
  const showCustomFolder = customFolder || !folderListed;
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="icon-btn" aria-label="Settings" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(!open); setCustomFont(false); setCustomFolder(false); }}><Settings size={16} strokeWidth={1.5} /></button>
      {open && (
        <div className="menu settings" role="dialog" aria-label="Settings">
          <div className="set-group">
            <div className="set-title">Appearance</div>
            <label className="set-row"><span>Theme</span>
              <select className="field" value={theme} onChange={(e) => onTheme(e.target.value as ThemeId)}>
                {THEMES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
          <div className="set-group">
            <div className="set-title">Terminal</div>
            <label className="set-row"><span>Font</span>
              <select className="field" value={showCustomFont ? CUSTOM : value.fontFamily} onChange={(e) => {
                if (e.target.value === CUSTOM) setCustomFont(true);
                else { setCustomFont(false); onChange({ ...value, fontFamily: e.target.value }); }
              }}>
                {FONT_CHOICES.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value={CUSTOM}>Custom…</option>
              </select>
            </label>
            {showCustomFont && (
              <div className="set-row"><span />
                <input className="field" placeholder="Font name" aria-label="Custom font" autoFocus defaultValue={preset ? "" : value.fontFamily}
                  onChange={(e) => { setCustomFont(true); if (e.target.value.trim()) onChange({ ...value, fontFamily: e.target.value.trim() }); }} />
              </div>
            )}
            <div className="set-row"><span>Size</span>
              <SizeStepper value={value.fontSize} onSize={(fontSize) => onChange({ ...value, fontSize })} />
            </div>
          </div>
          <div className="set-group">
            <div className="set-title">New session</div>
            <label className="set-row"><span>Agent</span>
              <select className="field" aria-label="Default agent" value={pane.agent} onChange={(e) => onPane({ ...pane, agent: e.target.value as AgentKind })}>
                {AGENT_CHOICES.map(([a, n]) => <option key={a} value={a}>{n}</option>)}
              </select>
            </label>
            <label className="set-row"><span>Folder</span>
              <select className="field" aria-label="Default folder" title={pane.cwd} value={showCustomFolder ? CUSTOM : pane.cwd} onChange={(e) => {
                if (e.target.value === CUSTOM) setCustomFolder(true);
                else { setCustomFolder(false); onPane({ ...pane, cwd: e.target.value }); }
              }}>
                {folders.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value={CUSTOM}>Custom…</option>
              </select>
            </label>
            {showCustomFolder && (
              <div className="set-row"><span />
                <input className="field" placeholder="Folder path" aria-label="Custom folder" autoFocus defaultValue={folderListed ? "" : pane.cwd}
                  onChange={(e) => { setCustomFolder(true); if (e.target.value.trim()) onPane({ ...pane, cwd: e.target.value.trim() }); }} />
              </div>
            )}
            <label className="set-row"><span>Restore</span>
              <input type="checkbox" aria-label="Restore open sessions" checked={restorePanes} onChange={(e) => onRestorePanes(e.target.checked)} />
            </label>
            <div className="menu-help">New session은 이 에이전트와 폴더로 열립니다. Restore를 켜면 앱을 다시 열 때 열려 있던 칸을 같은 배치로 엽니다. Hermes와, 이어 열었거나 가져온 Oh My Pi 세션은 같은 대화를 잇고, 나머지는 같은 폴더에서 새로 엽니다.</div>
          </div>
          <div className="set-group">
            <div className="set-title">Notifications</div>
            <label className="set-row"><span>Finished</span>
              <input type="checkbox" aria-label="Notify when finished" checked={notify.done} onChange={(e) => saveNotify({ ...loadNotify(), done: e.target.checked })} />
            </label>
            <label className="set-row"><span>Needs you</span>
              <input type="checkbox" aria-label="Notify when a session needs you" checked={notify.needs} onChange={(e) => saveNotify({ ...loadNotify(), needs: e.target.checked })} />
            </label>
            <div className="menu-help">작업이 끝나거나 답이 필요할 때 OS 알림을 띄웁니다. 알림을 누르면 그 칸으로 갑니다.</div>
          </div>
          {isTauri && (
            <div className="set-group">
              <div className="set-title">Hermes</div>
              <div className="set-row"><span>Status</span><span className="set-value">{hermes?.connected ? "Connected" : "Not connected"}</span></div>
              {hermes?.outdated && (
                <div className="set-row"><span>훅이 이전 버전입니다</span>
                  <button className="btn" onClick={() => hermesCall(hermesConnect, true)}>Update</button>
                </div>
              )}
              {hermes && !hermes.exe && <div className="menu-help">hermes 실행 파일을 찾지 못했습니다.</div>}
              <div className="set-row"><span>Folder</span><span className="set-value ellipsis" title={hermes?.home}>{hermes?.home}</span></div>
              <div className="set-row"><span />
                <button className="btn" disabled={!hermes} onClick={() => hermesCall(hermes?.connected ? hermesDisconnect : hermesConnect, true)}>{hermes?.connected ? "Disconnect" : "Connect"}</button>
              </div>
              {(restart === "ask" || restart === "busy") && <div className="menu-help">변경을 적용하려면 Hermes gateway를 다시 시작해야 합니다. 실행 중인 Hermes 작업은 중단됩니다.</div>}
              {(restart === "ask" || restart === "busy") && (
                <div className="set-row"><span />
                  <button className="btn" disabled={restart === "busy"} onClick={() => { setError(""); setRestart("busy"); hermesGatewayStop().then(() => setRestart("done"), (e) => { setError(String(e)); setRestart("ask"); }); }}>{restart === "busy" ? "Stopping…" : "Restart gateway"}</button>
                </div>
              )}
              {restart === "done" && <div className="menu-help">gateway를 멈췄습니다. 다음 Hermes 세션부터 적용됩니다.</div>}
              {error && <div className="menu-help set-error">{error}</div>}
              <div className="menu-help">Hermes의 config.yaml에 훅을 추가합니다.</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
