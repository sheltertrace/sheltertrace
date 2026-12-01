"use client";
import { bg as bgColor, edge as edgeColor, fg as fgColor } from "@/lib/tone";
import { useState } from "react";

interface Props {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  color?: string;
}

export default function CollapsibleSection({ title, children, defaultOpen = true, color }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ marginBottom: 12, background: "var(--d-surface, transparent)", border: `1px solid ${edgeColor(color || "var(--d-border, var(--border-light))")}`, borderRadius: 8, overflow: "hidden" }}>
      <div
        onClick={() => setOpen(!open)}
        style={{ padding: "9px 14px", background: color ? bgColor(`${color}18`) : "var(--d-surface-alt, var(--bg))", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: open ? `1px solid ${edgeColor(color || "var(--border-light)")}` : "none" }}
      >
        <span style={{ fontSize: 13, fontWeight: 700, color: fgColor(color || "var(--text)") }}>{title}</span>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{open ? "▼" : "▶"}</span>
      </div>
      {open && <div style={{ padding: 14 }}>{children}</div>}
    </div>
  );
}
