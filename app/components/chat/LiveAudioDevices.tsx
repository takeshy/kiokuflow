import { useEffect, useState } from "react";
import { Check, Mic } from "lucide-react";

export function savedLiveDevice(root: string, kind: MediaDeviceKind) {
  try { return localStorage.getItem(`kiokuflow:live:${root}:${kind}`) ?? ""; }
  catch { return ""; }
}

export function LiveAudioDevices({ busy, root, audio, ja, microphone, onMicrophone, onBusy }: {
  busy: boolean;
  root: string;
  audio: HTMLAudioElement | null;
  ja: boolean;
  microphone: string;
  onMicrophone: (id: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [speaker, setSpeaker] = useState(() => savedLiveDevice(root, "audiooutput"));
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState(false);
  const [error, setError] = useState("");
  const media = navigator.mediaDevices;
  const output = typeof audio?.setSinkId === "function";

  useEffect(() => {
    if (!media?.enumerateDevices || testing) return;
    let timer: number;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      const list = await media.enumerateDevices().catch(() => []);
      if (request === generation && list.length) setDevices(list);
    };
    void refresh();
    const changed = () => { clearTimeout(timer); timer = window.setTimeout(refresh, 200); };
    media.addEventListener?.("devicechange", changed);
    return () => { generation++; clearTimeout(timer); media.removeEventListener?.("devicechange", changed); };
  }, [media, testing]);

  useEffect(() => {
    if (!audio || !output || speaker === audio.sinkId) return;
    let active = true;
    onBusy(true);
    void audio.setSinkId(speaker).catch(cause => {
      if (!active) return;
      setError(String(cause));
      setSpeaker(audio.sinkId);
      try { localStorage.setItem(`kiokuflow:live:${root}:audiooutput`, audio.sinkId); } catch { /* Storage may be disabled. */ }
    }).finally(() => { if (active) onBusy(false); });
    return () => { active = false; onBusy(false); };
  }, [root, audio, output, speaker, onBusy]);

  if (!media?.enumerateDevices) return null;
  const select = (kind: MediaDeviceKind, label: string, value: string) => {
    const items = devices.filter(item => item.kind === kind && item.deviceId && item.deviceId !== "default");
    const selected = items.find(item => item.deviceId === value);
    return <label>{label}<select aria-label={label} title={selected?.label} disabled={busy} value={value} onChange={event => {
      const id = event.target.value;
      setError("");
      if (kind === "audioinput") { setTested(false); onMicrophone(id); }
      else setSpeaker(id);
      try { localStorage.setItem(`kiokuflow:live:${root}:${kind}`, id); } catch { /* Storage may be disabled. */ }
    }}>
      <option value="">{ja ? "システム既定" : "System default"}</option>
      {value && !selected && <option value={value}>{ja ? "選択した機器が見つかりません" : "Selected device unavailable"}</option>}
      {items.map((device, i) => <option key={device.deviceId} value={device.deviceId}>{device.label || `${label} ${i + 1}`}</option>)}
    </select></label>;
  };
  const test = async () => {
    setTesting(true); onBusy(true); setTested(false); setError("");
    try {
      const stream = await media.getUserMedia({ audio: microphone ? { deviceId: { exact: microphone } } : true });
      try { setDevices(await media.enumerateDevices()); setTested(true); }
      finally { stream.getTracks().forEach(track => track.stop()); }
    } catch (cause) { setError(String(cause)); }
    finally { setTesting(false); onBusy(false); }
  };
  return <>
    <div className="live-fields live-devices">
      {select("audioinput", ja ? "マイク" : "Microphone", microphone)}
      <button type="button" disabled={busy} onClick={test} aria-label={ja ? "マイクをテスト" : "Test microphone"}
        className="live-button border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800">
        {tested ? <Check size={16} className="text-green-600" /> : <Mic size={16} />}
        {testing ? "…" : tested ? (ja ? "確認済み" : "Tested") : (ja ? "テスト" : "Test")}
      </button>
      {output && (speaker || devices.some(item => item.kind === "audiooutput" && item.deviceId && item.deviceId !== "default"))
        && select("audiooutput", ja ? "スピーカー" : "Speaker", speaker)}
    </div>
    {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
  </>;
}
