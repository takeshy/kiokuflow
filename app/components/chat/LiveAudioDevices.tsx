import { useEffect, useState } from "react";

export function LiveAudioDevices({ audio, disabled, ja, microphone, onMicrophone, onError }: {
  audio: HTMLAudioElement | null;
  disabled: boolean;
  ja: boolean;
  microphone: string;
  onMicrophone: (id: string) => void;
  onError: (error: string) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [speaker, setSpeaker] = useState("");
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState(false);
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  useEffect(() => {
    if (!media?.enumerateDevices) return;
    let active = true;
    const refresh = () => void media.enumerateDevices().then(list => { if (active) setDevices(list); }).catch(() => {});
    refresh();
    media.addEventListener?.("devicechange", refresh);
    return () => { active = false; media.removeEventListener?.("devicechange", refresh); };
  }, [media, disabled]);
  if (!media?.enumerateDevices) return null;
  const select = (kind: MediaDeviceKind, label: string, value: string, change: (id: string) => void) => {
    const items = devices.filter(item => item.kind === kind && item.deviceId && item.deviceId !== "default");
    return <label>{label}<select aria-label={label} className="ml-2 min-h-11 max-w-full rounded border bg-transparent p-1"
      disabled={disabled || testing} value={value} onChange={event => change(event.target.value)}>
      <option value="">{ja ? "システム既定" : "System default"}</option>
      {items.map((device, i) => <option key={device.deviceId} value={device.deviceId}>{device.label || `${label} ${i + 1}`}</option>)}
    </select></label>;
  };
  return <>
    {select("audioinput", ja ? "マイク" : "Microphone", microphone, id => { setTested(false); onMicrophone(id); })}
    <button type="button" disabled={disabled || testing} className="rounded border px-2" onClick={async () => {
      setTesting(true); setTested(false);
      try {
        const stream = await media.getUserMedia({ audio: microphone ? { deviceId: { exact: microphone } } : true });
        stream.getTracks().forEach(track => track.stop());
        setDevices(await media.enumerateDevices()); onError(""); setTested(true);
      } catch (error) { onError(String(error)); } finally { setTesting(false); }
    }}>{tested ? (ja ? "マイク確認済み" : "Microphone tested") : (ja ? "マイクをテスト" : "Test microphone")}</button>
    {audio && typeof audio.setSinkId === "function" && devices.some(item => item.kind === "audiooutput" && item.deviceId && item.deviceId !== "default")
      && select("audiooutput", ja ? "スピーカー" : "Speaker", speaker, id => {
        void audio.setSinkId(id).then(() => setSpeaker(id)).catch(error => onError(String(error)));
      })}
  </>;
}
