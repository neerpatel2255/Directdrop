import { ArrowRight, Laptop, Radar } from "lucide-react";
import { session } from "../lib/session";
import { useApp } from "../store/app";

export function Nearby() {
  const { discovery, devices, signaling, inviting } = useApp();
  return (
    <section className="nearby" aria-label="Nearby devices">
      <div className="nearby-bar">
        <span className="nearby-icon">
          <Radar size={23} aria-hidden="true" />
        </span>
        <div>
          <h2>Nearby devices</h2>
          <p>Pair with a device on the same network.</p>
        </div>
        <button
          className="button secondary"
          onClick={() => session.discover(!discovery)}
        >
          {discovery ? "Stop discovery" : "Find devices"}
        </button>
      </div>
      {discovery && (
        <div className="nearby-results">
          {!devices.length && (
            <p role="status">
              {signaling === "online"
                ? "Open DirectDrop and choose Find devices on the other device."
                : "Connecting to nearby discovery…"}
            </p>
          )}
          {inviting && (
            <p role="status">Waiting for the other device to accept…</p>
          )}
          {!!devices.length && (
            <ul>
              {devices.map((device) => (
                <li key={device.id}>
                  <button
                    disabled={inviting}
                    onClick={() => session.invite(device.id)}
                  >
                    <Laptop size={19} />
                    {device.name}
                    <ArrowRight size={17} className="push" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
