import { Laptop, LockKeyhole, ShieldCheck, Smartphone } from "lucide-react";

const steps = [
  ["Choose your files", "Pick one file or add several at once."],
  ["Connect your devices", "Share a link, room code, or QR code."],
  ["Accept and save", "The receiver chooses which files to keep."],
];

export function Guide() {
  return (
    <aside className="guide" id="how-it-works" aria-labelledby="guide-title">
      <div className="route-art" aria-hidden="true">
        <span className="device-symbol">
          <Laptop size={34} strokeWidth={1.55} />
        </span>
        <span className="route-track" />
        <span className="route-lock">
          <LockKeyhole size={17} strokeWidth={2} />
        </span>
        <span className="route-track" />
        <span className="device-symbol">
          <Smartphone size={30} strokeWidth={1.55} />
        </span>
      </div>
      <div className="guide-content">
        <h2 id="guide-title">How it works</h2>
        <ol>
          {steps.map(([title, description], index) => (
            <li key={title}>
              <span className="step-number" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3>{title}</h3>
                <p>{description}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="guide-note">
        <ShieldCheck size={19} aria-hidden="true" />
        <span>End-to-end encrypted</span>
      </div>
    </aside>
  );
}
