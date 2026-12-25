import { useState } from "react";

/** Application brand tile with a deterministic first-letter fallback. */
export function ApplicationBrandIcon({
  appId,
  name,
  iconUrl,
}: {
  appId: string;
  name: string;
  iconUrl?: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="cloud-application-icon" aria-hidden="true">
      {Array.from(name)[0] ?? "A"}
      {iconUrl && !failed ? (
        <img
          src={"/v1/application-brand/" + encodeURIComponent(appId)}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : null}
    </span>
  );
}
