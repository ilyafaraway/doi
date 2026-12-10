import type { ReactNode } from "react";
import { CheckCircle, Clock, Loader } from "../../../shared/ui/icons";
import { useMonoWorkCounts } from "../model/monoWorkList";

/**
 * doi fork: Mono layout — what the sidebar lists, as three counts over the
 * Mono chat for when the sidebar is closed: needs you, working, done. The
 * icons are the Tasks panel's; the pills are the Overview button's.
 */
export function MonoWorkBadges({
  onClick,
  className = "",
}: {
  /** Opens the sidebar, where the threads are. */
  onClick?: () => void;
  className?: string;
}) {
  const counts = useMonoWorkCounts();
  return (
    <div className={`flex items-center gap-1 ${className}`}>
      <Badge
        label="Needs you"
        count={counts.needs}
        onClick={onClick}
        icon={<Clock className="size-3.5 text-amber-400" strokeWidth={1.75} />}
      />
      <Badge
        label="Working"
        count={counts.working}
        onClick={onClick}
        icon={
          <Loader
            className={`size-3.5 text-content/55 ${
              counts.working ? "animate-spin motion-reduce:animate-none" : ""
            }`}
            strokeWidth={1.75}
          />
        }
      />
      <Badge
        label="Done"
        count={counts.done}
        onClick={onClick}
        icon={
          <CheckCircle
            className="size-3.5 text-emerald-400/90"
            strokeWidth={1.75}
          />
        }
      />
    </div>
  );
}

function Badge({
  label,
  count,
  icon,
  onClick,
}: {
  label: string;
  count: number;
  icon: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      title={`${label}: ${count}`}
      aria-label={`${label}: ${count}`}
      data-tauri-drag-region="false"
      onClick={onClick}
      className={`flex h-6 items-center gap-1.5 rounded-md bg-content/5 px-2 text-[12px] tabular-nums text-content/70 hover:bg-content/8 hover:text-content ${
        count ? "" : "opacity-45"
      }`}
    >
      {icon}
      {count}
    </button>
  );
}
