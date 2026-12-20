/**
 * ToneIcon: the status icon that goes with a result tone.
 *
 * Props:
 *   tone   'good' | 'warn' | 'bad' | 'neutral' (anything else renders as neutral)
 *   size   icon size in px (default 14)
 *   color  optional CSS colour; defaults to `currentColor` so the parent decides
 *
 * The icon is decorative (aria-hidden); always pair it with visible text.
 */
import { AlertCircle, AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { normalizeTone } from "./tones";

const ICONS = { good: CheckCircle2, warn: AlertTriangle, bad: AlertCircle, neutral: Clock };

export default function ToneIcon({ tone = "neutral", size = 14, color }) {
  const Icon = ICONS[normalizeTone(tone)];
  return <Icon size={size} color={color} aria-hidden="true" focusable="false" />;
}
