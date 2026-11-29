import { KeyRound } from 'lucide-react';
import type { AiSettings } from '@pdfshush/ai-provider/browser';
import { AiSettingsCard } from '@/components/ai/ai-settings-card';
import type { AiMode } from '@/lib/ai/mode';

interface AiSetupSectionProps {
  settings: AiSettings;
  mode: AiMode;
  /** Whether this deployment offers the pdfshush trial. */
  managedAvailable: boolean;
  onSave(settings: AiSettings): void;
  onModeChange(mode: AiMode): void;
  /** Erase everything stored (key included). Omit to hide the affordance. */
  onForget?(): void;
}

/**
 * The connect-a-model card that overlaps the frontispiece while no usable
 * model exists. Both AI surfaces render the same card: the studio workspace
 * under its cover, and the editor under its frontispiece.
 */
export function AiSetupSection({
  settings,
  mode,
  managedAvailable,
  onSave,
  onModeChange,
  onForget,
}: AiSetupSectionProps) {
  return (
    <section className="studio-setup" aria-labelledby="studio-setup-title">
      <div className="studio-setup-intro is-compact">
        <span className="studio-setup-glyph" aria-hidden>
          <KeyRound className="h-4 w-4" />
        </span>
        <h2 id="studio-setup-title" className="studio-setup-title">
          Connect a model
        </h2>
      </div>
      <div className="studio-setup-form">
        <AiSettingsCard
          settings={settings}
          onSave={onSave}
          mode={mode}
          onModeChange={onModeChange}
          managedAvailable={managedAvailable}
          surface="plain"
          showHead={false}
          {...(onForget ? { onForget } : {})}
        />
      </div>
    </section>
  );
}
