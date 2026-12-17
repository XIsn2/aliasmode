export function MoreLoginProxyStatusSvg({ status }: { status: "idle" | "working" | "unstable" | "failed" | "unavailable" }) {
  if (status === "idle") {
    return (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="7.8" stroke="currentColor" strokeWidth="1.6" />
        <path d="M13.2 7.5A4.3 4.3 0 1 0 14.1 10.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="10" cy="10" r="1.7" fill="currentColor" />
      </svg>
    );
  }
  if (status === "working") {
    return (
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8.2" stroke="#16a34a" strokeWidth="1.7" />
        <path d="M13.5 7.4A4.6 4.6 0 1 0 14.4 11" stroke="#16a34a" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="10" cy="10" r="1.9" fill="#16a34a" />
      </svg>
    );
  }
  if (status === "unstable") {
    return (
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8.2" stroke="#d97706" strokeWidth="1.7" />
        <path d="M10 6v4.6M10 13.5h.01" stroke="#d97706" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8.2" stroke="#dc2626" strokeWidth="1.7" />
      <path d="M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4" stroke="#dc2626" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  "united states": "US",
  "united states of america": "US",
  "usa": "US",
  "japan": "JP",
  "united kingdom": "GB",
  "great britain": "GB",
  "germany": "DE",
  "france": "FR",
  "singapore": "SG",
  "hong kong": "HK",
  "taiwan": "TW",
  "china": "CN",
  "south korea": "KR",
  "korea": "KR",
  "republic of korea": "KR",
  "netherlands": "NL",
  "russia": "RU",
  "russian federation": "RU",
  "canada": "CA",
  "australia": "AU",
  "vietnam": "VN",
  "turkey": "TR",
  "india": "IN",
  "brazil": "BR",
  "indonesia": "ID",
  "italy": "IT",
  "spain": "ES",
  "sweden": "SE",
  "switzerland": "CH",
  "poland": "PL",
};

export function normalizeCountryCode(country?: string): string {
  const raw = (country ?? "").trim();
  if (!raw) return "";
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  const mapped = COUNTRY_NAME_TO_CODE[raw.toLowerCase()];
  if (mapped) return mapped;
  return raw.slice(0, 2).toUpperCase();
}

export function CountryFlagBadge({ country }: { country?: string }) {
  const cc = normalizeCountryCode(country);
  if (!cc) return null;
  if (cc === "JP") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#ffffff" />
          <circle cx="7" cy="5" r="2.6" fill="#bc002d" />
        </svg>
      </span>
    );
  }
  if (cc === "US") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#b22234" />
          <path d="M0 1.5h14M0 3.8h14M0 6.1h14M0 8.4h14" stroke="#ffffff" strokeWidth="1.1" />
          <rect width="6.2" height="5.4" fill="#3c3b6e" />
        </svg>
      </span>
    );
  }
  if (cc === "GB" || cc === "UK") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#012169" />
          <path d="M0 0l14 10M14 0L0 10" stroke="#ffffff" strokeWidth="1.8" />
          <path d="M7 0v10M0 5h14" stroke="#ffffff" strokeWidth="2.6" />
          <path d="M7 0v10M0 5h14" stroke="#c8102e" strokeWidth="1.4" />
        </svg>
      </span>
    );
  }
  if (cc === "DE") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill="#111111" />
          <rect y="3.3" width="14" height="3.4" fill="#dd0000" />
          <rect y="6.6" width="14" height="3.4" fill="#ffce00" />
        </svg>
      </span>
    );
  }
  if (cc === "FR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="4.7" height="10" fill="#002395" />
          <rect x="4.7" width="4.6" height="10" fill="#ffffff" />
          <rect x="9.3" width="4.7" height="10" fill="#ed2939" />
        </svg>
      </span>
    );
  }
  if (cc === "SG") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="5" fill="#ef3340" />
          <rect y="5" width="14" height="5" fill="#ffffff" />
        </svg>
      </span>
    );
  }
  if (cc === "HK" || cc === "CN" || cc === "VN" || cc === "TW" || cc === "TR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#de2910" />
          <circle cx="4.5" cy="4" r="1.6" fill="#ffde00" />
        </svg>
      </span>
    );
  }
  if (cc === "KR") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#ffffff" />
          <circle cx="7" cy="5" r="2.4" fill="#cd2e3a" />
          <path d="M4.6 5a2.4 2.4 0 0 0 4.8 0z" fill="#0047a0" />
        </svg>
      </span>
    );
  }
  if (cc === "NL" || cc === "RU") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill={cc === "NL" ? "#ae1c28" : "#ffffff"} />
          <rect y="3.3" width="14" height="3.4" fill={cc === "NL" ? "#ffffff" : "#0039a6"} />
          <rect y="6.6" width="14" height="3.4" fill={cc === "NL" ? "#21468b" : "#d52b1e"} />
        </svg>
      </span>
    );
  }
  if (cc === "CA") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="3.5" height="10" fill="#d80621" />
          <rect x="3.5" width="7" height="10" fill="#ffffff" />
          <rect x="10.5" width="3.5" height="10" fill="#d80621" />
          <circle cx="7" cy="5" r="1.8" fill="#d80621" />
        </svg>
      </span>
    );
  }
  if (cc === "AU") {
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="10" fill="#00008b" />
          <rect width="6.5" height="5" fill="#012169" />
          <path d="M3.25 0v5M0 2.5h6.5" stroke="#ffffff" strokeWidth="1.2" />
          <path d="M3.25 0v5M0 2.5h6.5" stroke="#e4002b" strokeWidth="0.6" />
          <circle cx="10.5" cy="3.2" r="0.9" fill="#ffffff" />
          <circle cx="10.2" cy="7.2" r="1.1" fill="#ffffff" />
        </svg>
      </span>
    );
  }
  if (cc === "IT" || cc === "ES" || cc === "SE" || cc === "CH" || cc === "PL" || cc === "IN" || cc === "BR" || cc === "ID") {
    const tri: Record<string, [string, string, string]> = {
      IT: ["#009246", "#ffffff", "#ce2b37"],
      ES: ["#aa151b", "#f1bf00", "#aa151b"],
      SE: ["#006aa7", "#fecc00", "#006aa7"],
      CH: ["#d52b1e", "#ffffff", "#d52b1e"],
      PL: ["#ffffff", "#ffffff", "#dc143c"],
      IN: ["#ff9933", "#ffffff", "#138808"],
      BR: ["#009c3b", "#ffdf00", "#009c3b"],
      ID: ["#ce1126", "#ce1126", "#ffffff"],
    };
    const [c1, c2, c3] = tri[cc]!;
    if (cc === "IT") {
      return (
        <span className="morelogin-flag">
          <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
            <rect width="4.7" height="10" fill={c1} />
            <rect x="4.7" width="4.6" height="10" fill={c2} />
            <rect x="9.3" width="4.7" height="10" fill={c3} />
          </svg>
        </span>
      );
    }
    return (
      <span className="morelogin-flag">
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
          <rect width="14" height="3.4" fill={c1} />
          <rect y="3.3" width="14" height="3.4" fill={c2} />
          <rect y="6.6" width="14" height="3.4" fill={c3} />
        </svg>
      </span>
    );
  }
  return <span className="morelogin-flag">{cc.slice(0, 2)}</span>;
}
