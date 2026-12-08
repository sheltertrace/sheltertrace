// Status tags for the Virtual Shelter: rabies, spay/neuter, intake.
// Same two sizes as the original rabies badge: "cell" is the tiny corner tag on
// a floorplan kennel, "inline" is the pill beside a name.
//
// No state depends on colour alone: every state has its own symbol (✓ ✗ ? – !)
// and the uncertain ones have their own border (dashed: unknown, dotted: no
// record), so they read for a colourblind officer and in black and white.
import type { CSSProperties } from "react";
import {
  FIXED_BADGE, INTAKE_BADGE, RABIES_BADGE,
  type FixedState, type RabiesState,
} from "@/lib/animalStatus";

type Look = "success" | "danger" | "neutral" | "unknown" | "absent" | "intake";

// Literal tokens (the contrast test reads them), light-mode fallbacks after the comma.
const LOOK: Record<Look, CSSProperties> = {
  success: { background: "var(--d-success-fill, #15803d)", color: "var(--d-on-fill, #fff)", border: "1px solid var(--d-success-fill, #15803d)" },
  danger:  { background: "var(--d-danger-fill, #dc2626)", color: "var(--d-on-fill, #fff)", border: "1px solid var(--d-danger-fill, #dc2626)" },
  neutral: { background: "var(--d-neutral-fill, #475569)", color: "var(--d-on-fill, #fff)", border: "1px solid var(--d-neutral-fill, #475569)" },
  unknown: { background: "var(--d-warning-bg, #fffbeb)", color: "var(--d-warning-fg, #854d0e)", border: "1px dashed var(--d-warning-edge, #b45309)" },
  absent:  { background: "var(--d-neutral-bg, #f1f5f9)", color: "var(--d-neutral-fg, #334155)", border: "1px dotted var(--d-neutral-edge, #64748b)" },
  intake:  { background: "var(--d-orange-fill, #c2410c)", color: "var(--d-on-fill, #fff)", border: "1px solid var(--d-orange-fill, #c2410c)" },
};

const RABIES_LOOK: Record<RabiesState, Look> = { current: "success", expired: "danger", unknown: "unknown", none: "absent" };
const FIXED_LOOK: Record<FixedState, Look> = { altered: "success", not_altered: "neutral", unknown: "unknown" };

const RABIES_TITLE: Record<RabiesState, string> = {
  current: "Rabies: current",
  expired: "Rabies: expired",
  unknown: "Rabies: cannot confirm (tag without expiry, or a vaccination without a status or date). Verify.",
  none: "Rabies: no vaccination or tag recorded",
};
const FIXED_TITLE: Record<FixedState, string> = {
  altered: "Spayed/neutered",
  not_altered: "Not spayed/neutered (recorded)",
  unknown: "Spay/neuter status UNKNOWN: not recorded. Check the medical record before scheduling surgery.",
};

type Size = "cell" | "inline";
type Corner = "bottom-right" | "bottom-left" | "top-left";

function Tag({ look, text, title, size, corner }: { look: Look; text: string; title: string; size: Size; corner: Corner }) {
  if (size === "cell") {
    const [v, h] = corner.split("-") as ["top" | "bottom", "left" | "right"];
    return (
      <div title={title} aria-label={title} style={{
        position: "absolute", [v]: 1, [h]: 1,
        ...LOOK[look], borderRadius: 2,
        fontSize: 5, fontWeight: 800, padding: "0px 2px", lineHeight: "8px",
        letterSpacing: "0.2px", whiteSpace: "nowrap",
      }}>
        {text}
      </div>
    );
  }
  return (
    <span title={title} style={{
      display: "inline-block",
      ...LOOK[look], borderRadius: 4, fontSize: 10, fontWeight: 700,
      padding: "1px 5px", marginLeft: 4, whiteSpace: "nowrap",
    }}>
      {text}
    </span>
  );
}

export function RabiesTag({ state, size }: { state: RabiesState; size: Size }) {
  return <Tag look={RABIES_LOOK[state]} text={RABIES_BADGE[state][size === "cell" ? "short" : "long"]} title={RABIES_TITLE[state]} size={size} corner="bottom-right" />;
}

export function FixedTag({ state, size }: { state: FixedState; size: Size }) {
  return <Tag look={FIXED_LOOK[state]} text={FIXED_BADGE[state][size === "cell" ? "short" : "long"]} title={FIXED_TITLE[state]} size={size} corner="bottom-left" />;
}

/** Shown only for an incomplete intake: staff see exceptions, not a wall of green. */
export function IntakeTag({ incomplete, size }: { incomplete: boolean; size: Size }) {
  if (!incomplete) return null;
  return <Tag look="intake" text={INTAKE_BADGE[size === "cell" ? "short" : "long"]} title="Intake not marked complete. Open the animal to check and mark it." size={size} corner="top-left" />;
}
