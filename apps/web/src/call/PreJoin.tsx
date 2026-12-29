import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { Room } from '../api';
import { Button } from '../ui';
import { deviceProblem, useDevices, usePreview } from './devices';

export type Choices = { camera: boolean; microphone: boolean; cameraId: string; microphoneId: string };

export function PreJoin({ room, onJoin }: { room: Room; onJoin: (choices: Choices) => void }) {
  const [camera, setCamera] = useState(true);
  const [microphone, setMicrophone] = useState(true);
  const [cameraId, setCameraId] = useState('');
  const [microphoneId, setMicrophoneId] = useState('');
  const video = usePreview('camera', camera, cameraId);
  const audio = usePreview('microphone', microphone, microphoneId);
  const devices = useDevices(video.stream, audio.stream);

  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = video.stream;
  }, [video.stream]);

  const join = () =>
    onJoin({
      camera: camera && !video.error,
      microphone: microphone && !audio.error,
      cameraId,
      microphoneId,
    });

  return (
    <div className="prejoin">
      <div className="preview">
        <video ref={videoRef} autoPlay playsInline muted hidden={!video.stream} aria-label="Your camera preview" />
        {!video.stream && (
          <p>{!camera ? 'Your camera is off.' : video.error ? 'No camera picture.' : 'Starting your camera…'}</p>
        )}
      </div>
      <div className="card stack">
        <h1>{room.name}</h1>
        <DevicePicker
          kind="camera"
          on={camera}
          setOn={setCamera}
          value={cameraId}
          setValue={setCameraId}
          devices={devices.filter((d) => d.kind === 'videoinput')}
          error={video.error}
        />
        <DevicePicker
          kind="microphone"
          on={microphone}
          setOn={setMicrophone}
          value={microphoneId}
          setValue={setMicrophoneId}
          devices={devices.filter((d) => d.kind === 'audioinput')}
          error={audio.error}
        />
        <p className="notice">
          The host may record this call or broadcast it live. By joining, you agree to be recorded and broadcast.
        </p>
        <Button variant="primary" className="wide" trail="arrow" onClick={join}>
          Join call
        </Button>
        <Link to={`/rooms/${room.id}/recordings`}>See recordings</Link>
      </div>
    </div>
  );
}

type PickerProps = {
  kind: 'camera' | 'microphone';
  on: boolean;
  setOn: (on: boolean) => void;
  value: string;
  setValue: (id: string) => void;
  devices: MediaDeviceInfo[];
  error: unknown;
};

function DevicePicker({ kind, on, setOn, value, setValue, devices, error }: PickerProps) {
  const label = kind === 'camera' ? 'Camera' : 'Microphone';
  // Until permission is given the browser hides device names and ids.
  const known = devices.filter((d) => d.deviceId && d.deviceId !== 'default');
  return (
    <div className="picker">
      <label className="field">
        {label}
        <select aria-label={label} value={value} onChange={(e) => setValue(e.target.value)} disabled={!on}>
          <option value="">Default</option>
          {known.map((device, i) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || `${label} ${i + 1}`}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" className="switch" checked={on} onChange={(e) => setOn(e.target.checked)} />
        Join with {kind} on
      </label>
      {on && error ? (
        <p className="error" role="status">
          {deviceProblem(error, kind)} You can still join without it.
        </p>
      ) : null}
    </div>
  );
}
