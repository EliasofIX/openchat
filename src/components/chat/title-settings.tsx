"use client";

import { Check, ExternalLink, Globe, HardDrive, Loader2, RefreshCw, Sparkles, Type } from "@/components/icons";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_OLLAMA_BASE_URL,
  fetchCustomModels,
  fetchOllamaModels,
  PROVIDER_LABELS,
} from "@/lib/providers";
import type { ModelProvider, TitleGenerationSettings } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SettingsField, SettingsSection, SettingsToggleRow } from "./settings-ui";

type Props = {
  titleGeneration: TitleGenerationSettings;
  onTitleGenerationChange: (patch: Partial<TitleGenerationSettings>) => void;
  ollamaBaseUrl: string;
  customBaseUrl: string;
  customApiKey: string;
};

export function TitleSettings({
  titleGeneration,
  onTitleGenerationChange,
  ollamaBaseUrl,
  customBaseUrl,
  customApiKey,
}: Props) {
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [customModels, setCustomModels] = useState<string[]>([]);
  const [customModelsLoading, setCustomModelsLoading] = useState(false);
  const [customModelsError, setCustomModelsError] = useState<string | null>(null);

  const loadOllamaModels = useCallback(async () => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      const models = await fetchOllamaModels(ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL);
      const names = models.map((entry) => entry.name);
      setOllamaModels(names);
      if (
        names.length > 0 &&
        titleGeneration.provider === "ollama" &&
        !names.includes(titleGeneration.model.trim()) &&
        !titleGeneration.model.trim()
      ) {
        onTitleGenerationChange({ model: names[0] });
      }
    } catch (err) {
      setOllamaModels([]);
      setModelsError((err as Error).message);
    } finally {
      setModelsLoading(false);
    }
  }, [ollamaBaseUrl, onTitleGenerationChange, titleGeneration.model, titleGeneration.provider]);

  const loadCustomModels = useCallback(async () => {
    setCustomModelsLoading(true);
    setCustomModelsError(null);
    try {
      const models = await fetchCustomModels(customBaseUrl, customApiKey);
      const names = models.map((entry) => entry.name);
      setCustomModels(names);
      if (
        names.length > 0 &&
        titleGeneration.provider === "custom" &&
        !names.includes(titleGeneration.model.trim()) &&
        !titleGeneration.model.trim()
      ) {
        onTitleGenerationChange({ model: names[0] });
      }
    } catch (err) {
      setCustomModels([]);
      setCustomModelsError((err as Error).message);
    } finally {
      setCustomModelsLoading(false);
    }
  }, [
    customApiKey,
    customBaseUrl,
    onTitleGenerationChange,
    titleGeneration.model,
    titleGeneration.provider,
  ]);

  useEffect(() => {
    if (titleGeneration.provider === "ollama" && titleGeneration.enabled) {
      void loadOllamaModels();
    }
  }, [titleGeneration.provider, titleGeneration.enabled, loadOllamaModels]);

  return (
    <SettingsSection
      icon={Type}
      title="Chat titles"
      description="Automatically name conversations after the first reply using a lightweight model."
    >
      <SettingsToggleRow
        label="Generate titles with AI"
        description="Replace the first-message preview with a short AI-generated title."
        checked={titleGeneration.enabled}
        onChange={(enabled) => onTitleGenerationChange({ enabled })}
      />

      {titleGeneration.enabled && (
        <div className="space-y-3 rounded-xl border border-border bg-muted p-3">
          <SettingsField label="Provider">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <ProviderCard
                icon={Sparkles}
                label={PROVIDER_LABELS.openrouter}
                description="Fast cloud models"
                selected={titleGeneration.provider === "openrouter"}
                onSelect={() => onTitleGenerationChange({ provider: "openrouter" })}
              />
              <ProviderCard
                icon={HardDrive}
                label={PROVIDER_LABELS.ollama}
                description="Local models"
                selected={titleGeneration.provider === "ollama"}
                onSelect={() => onTitleGenerationChange({ provider: "ollama" })}
              />
              <ProviderCard
                icon={Globe}
                label={PROVIDER_LABELS.custom}
                description="Same custom URL"
                selected={titleGeneration.provider === "custom"}
                onSelect={() => onTitleGenerationChange({ provider: "custom" })}
              />
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              Uses the API keys and URLs from Model providers.
            </p>
          </SettingsField>

          {titleGeneration.provider === "openrouter" ? (
            <SettingsField
              label="Title model"
              hint={
                <span>
                  Pick a fast, inexpensive model.{" "}
                  <a
                    href="https://openrouter.ai/models"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-foreground underline-offset-2 hover:underline"
                  >
                    Browse models
                    <ExternalLink size={10} />
                  </a>
                </span>
              }
            >
              <Input
                type="text"
                value={titleGeneration.model}
                onChange={(e) => onTitleGenerationChange({ model: e.target.value })}
                placeholder="Same as chat model"
                className="font-mono text-xs"
                spellCheck={false}
              />
            </SettingsField>
          ) : titleGeneration.provider === "ollama" ? (
            <SettingsField
              label="Title model"
              hint={
                <span>
                  Pull models with{" "}
                  <code className="text-[10px]">ollama pull &lt;model&gt;</code>, then refresh.
                </span>
              }
            >
              <div className="flex gap-2">
                {ollamaModels.length > 0 ? (
                  <select
                    value={titleGeneration.model}
                    onChange={(e) => onTitleGenerationChange({ model: e.target.value })}
                    className={cn(
                      "h-8 min-w-0 flex-1 rounded-lg border border-border bg-muted px-2.5 text-xs text-foreground outline-none",
                      "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    )}
                  >
                    <option value="">Select a model…</option>
                    {ollamaModels.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    type="text"
                    value={titleGeneration.model}
                    onChange={(e) => onTitleGenerationChange({ model: e.target.value })}
                    placeholder="llama3.2"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadOllamaModels()}
                  disabled={modelsLoading}
                  className="shrink-0 gap-1.5"
                >
                  {modelsLoading ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  Refresh
                </Button>
              </div>
              {modelsError && (
                <p className="mt-2 text-[11px] leading-relaxed text-destructive">{modelsError}</p>
              )}
            </SettingsField>
          ) : (
            <SettingsField
              label="Title model"
              hint="Uses the custom URL and key from Model providers. Refresh to list GET /models."
            >
              <div className="flex gap-2">
                {customModels.length > 0 ? (
                  <select
                    value={titleGeneration.model}
                    onChange={(e) => onTitleGenerationChange({ model: e.target.value })}
                    className={cn(
                      "h-8 min-w-0 flex-1 rounded-lg border border-border bg-muted px-2.5 text-xs text-foreground outline-none",
                      "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    )}
                  >
                    <option value="">Select a model…</option>
                    {titleGeneration.model.trim() &&
                      !customModels.includes(titleGeneration.model.trim()) && (
                        <option value={titleGeneration.model.trim()}>
                          {titleGeneration.model.trim()}
                        </option>
                      )}
                    {customModels.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    type="text"
                    value={titleGeneration.model}
                    onChange={(e) => onTitleGenerationChange({ model: e.target.value })}
                    placeholder="Same as chat model"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadCustomModels()}
                  disabled={customModelsLoading}
                  className="shrink-0 gap-1.5"
                >
                  {customModelsLoading ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  Refresh
                </Button>
              </div>
              {customModelsError && (
                <p className="mt-2 text-[11px] leading-relaxed text-destructive">
                  {customModelsError}
                </p>
              )}
            </SettingsField>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function ProviderCard({
  icon: Icon,
  label,
  description,
  selected,
  onSelect,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  description: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "relative rounded-xl border p-3 text-left transition",
        selected
          ? "border-foreground/20 bg-muted ring-1 ring-foreground/10"
          : "border-border bg-card hover:border-foreground/15 hover:bg-muted",
      )}
    >
      {selected && (
        <span className="absolute top-2.5 right-2.5 text-primary">
          <Check size={14} />
        </span>
      )}
      <div
        className={cn(
          "mb-2 grid size-8 place-items-center rounded-lg",
          selected ? "bg-foreground text-background" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon size={15} />
      </div>
      <p className="text-sm font-medium leading-none">{label}</p>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{description}</p>
    </button>
  );
}
