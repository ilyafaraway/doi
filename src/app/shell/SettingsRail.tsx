import {
  Archive,
  ArrowLeft,
  Bot,
  Inbox,
  FolderTree,
  Ghost,
  Globe,
  Internet,
  Keyboard,
  MessageSquare,
  Palette,
  SlidersHorizontal,
  Sparkles,
  type IconComponent,
} from "../../shared/ui/icons";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import {
  settingsSectionsByGroup,
  type SettingsSectionId,
} from "../../features/settings/model/settings";
// doi fork: Mono layout — settings of a single space.
import type { ReactNode } from "react";
import { useMonoLayout } from "../../features/settings/model/monoLayout";
import {
  saveActiveSpaceId,
  spaceColor,
  useSpaces,
} from "../../features/spaces/model/spaces";
import {
  openSettingsSpace,
  useSettingsSpace,
} from "../../features/spaces/model/spaceAppearance";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";

/** doi fork: the sections a space has its own copy of. */
const SPACE_SECTIONS: { id: SettingsSectionId; label: string }[] = [
  { id: "appearance", label: "Appearance" },
  // doi fork: Mono layout — the space's default accounts and its MCP.
  { id: "providers", label: "Providers & Accounts" },
  { id: "mcp", label: "MCP" },
];

const SECTION_ICONS: Record<SettingsSectionId, IconComponent> = {
  general: SlidersHorizontal,
  connections: Internet,
  appearance: Palette,
  keybindings: Keyboard,
  chat: MessageSquare,
  providers: Bot,
  mcp: Globe,
  skills: Sparkles,
  monos: Ghost,
  inbox: Inbox,
  worktrees: FolderTree,
  archive: Archive,
};

type Props = {
  section: SettingsSectionId;
  onSelect: (section: SettingsSectionId) => void;
  onClose: () => void;
};

/** Body of the project rail while settings are open. */
export function SettingsNav({ section, onSelect, onClose }: Props) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  // doi fork: Mono layout — a Spaces group, and a second level per space.
  const monoLayout = useMonoLayout();
  const { spaces } = useSpaces();
  const openSpaceId = useSettingsSpace();
  const openSpace = spaces.find((space) => space.id === openSpaceId);
  // A space's look exists only in the Mono layout; its rules everywhere.
  const spaceSections = SPACE_SECTIONS.filter(
    (item) => monoLayout || item.id !== "appearance",
  );

  if (openSpace) {
    return (
      <>
        <div
          ref={lockOverscroll}
          aria-label={`${openSpace.name} settings`}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-none px-2 py-3"
        >
          <NavRow
            label="Settings"
            icon={ArrowLeft}
            onClick={() => openSettingsSpace(null)}
          />
          <div className="flex flex-col gap-px">
            <div className="px-2 pb-1 text-xs font-semibold text-content/35">
              {openSpace.name}
            </div>
            {spaceSections.map((item) => (
              <NavRow
                key={item.id}
                label={item.label}
                icon={SECTION_ICONS[item.id]}
                active={item.id === section}
                onClick={() => onSelect(item.id)}
              />
            ))}
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-px p-2">
          <NavRow
            label="Back"
            icon={ArrowLeft}
            // One level up, like "← Settings" above; Back there closes.
            onClick={() => openSettingsSpace(null)}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div
        ref={lockOverscroll}
        aria-label="Settings"
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-none px-2 py-3"
      >
        {settingsSectionsByGroup().map((group) => (
          <div key={group.id} className="flex flex-col gap-px">
            <div className="px-2 pb-1 text-xs font-semibold text-content/35">
              {group.label}
            </div>
            {group.sections.map((item) => (
              <NavRow
                key={item.id}
                label={item.label}
                icon={SECTION_ICONS[item.id]}
                active={item.id === section}
                onClick={() => onSelect(item.id)}
              />
            ))}
          </div>
        ))}
        {spaces.length ? (
          <div className="flex flex-col gap-px">
            <div className="px-2 pb-1 text-xs font-semibold text-content/35">
              Spaces
            </div>
            {spaces.map((space) => (
              <NavRow
                key={space.id}
                label={space.name}
                iconNode={
                  <ProjectMascot
                    project={space.id}
                    color={spaceColor(space)}
                    name={null}
                    className="size-4 shrink-0"
                  />
                }
                onClick={() => {
                  // Its look is the one on screen while its settings are open.
                  saveActiveSpaceId(space.id);
                  openSettingsSpace(space.id);
                  onSelect(spaceSections[0].id);
                }}
              />
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col gap-px p-2">
        <NavRow label="Back" icon={ArrowLeft} onClick={onClose} />
      </div>
    </>
  );
}

function NavRow({
  label,
  icon: Icon,
  iconNode,
  active = false,
  onClick,
}: {
  label: string;
  icon?: IconComponent;
  /** doi fork: a ready-made icon, such as a space's mascot. */
  iconNode?: ReactNode;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
        active
          ? "bg-selection text-content"
          : "text-content/50 hover:bg-content/5 hover:text-content"
      }`}
    >
      {iconNode ??
        (Icon ? (
          <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
        ) : null)}
      <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">
        {label}
      </span>
    </button>
  );
}
