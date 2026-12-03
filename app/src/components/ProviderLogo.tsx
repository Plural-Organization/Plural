// A provider's mark: Plural's own provider artwork where the web client has it, Simple Icons
// (CC0) for the rest it knows, and a lettered tile in the brand's colour otherwise.
import {
  siAlibabacloud,
  siClaude,
  siGooglegemini,
  siOllama,
  siOpenrouter,
  siCloudflare,
  siCursor,
  siDeepseek,
  siGithubcopilot,
  siHuggingface,
  siKimi,
  siMinimax,
  siMistralai,
  siNvidia,
  siOpencode,
  siQwen,
  siVercel,
  siX,
  siXiaomi,
  type SimpleIcon,
} from "simple-icons";
import openai from "~/assets/providers/openai.svg?raw";
import { cn } from "~/lib/utils";
import { LogoMark } from "./LogoMark";

// OpenAI is not in Simple Icons; the web client's mark is drawn in the text colour.
const OPENAI = new Set(["openai", "codex_cli", "azure"]);
const OPENAI_PATH = /<path d="([^"]+)"/.exec(openai)?.[1] ?? "";

const ICONS: Record<string, SimpleIcon> = {
  anthropic: siClaude,
  anthropic_oauth: siClaude,
  claude_code: siClaude,
  gemini: siGooglegemini,
  gemini_cli: siGooglegemini,
  ollama: siOllama,
  openrouter: siOpenrouter,
  copilot_cli: siGithubcopilot,
  cursor_cli: siCursor,
  qwen_cli: siQwen,
  qwen_token_plan: siQwen,
  qwen_token_plan_cn: siQwen,
  qwen_token_plan_individual: siQwen,
  kimi_cli: siKimi,
  kimi_coding: siKimi,
  moonshotai: siKimi,
  moonshotai_cn: siKimi,
  grok_cli: siX,
  xai: siX,
  opencode_cli: siOpencode,
  minimax: siMinimax,
  minimax_cn: siMinimax,
  vercel_ai_gateway: siVercel,
  deepseek: siDeepseek,
  nvidia: siNvidia,
  mistral: siMistralai,
  huggingface: siHuggingface,
  cloudflare_workers_ai: siCloudflare,
  xiaomi: siXiaomi,
  xiaomi_token_plan_cn: siXiaomi,
  xiaomi_token_plan_ams: siXiaomi,
  xiaomi_token_plan_sgp: siXiaomi,
  ant_ling: siAlibabacloud,
};

// Brands Simple Icons does not carry: a letter on the brand's own colour.
const TILES: Record<string, [string, string]> = {
  groq: ["G", "#F55036"],
  together: ["T", "#0F6FFF"],
  fireworks: ["F", "#6720FF"],
  cerebras: ["C", "#F05A28"],
  baseten: ["B", "#1C1C1C"],
  amazon_bedrock: ["B", "#FF9900"],
  zai: ["Z", "#1F1F1F"],
  zai_coding_cn: ["Z", "#1F1F1F"],
  amp_cli: ["A", "#F34E3F"],
  custom: ["{}", "#52525B"],
};

/** Simple Icons that are black or near black read on a light tile, white on a dark one. */
function dark(hex: string): boolean {
  const value = Number.parseInt(hex, 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b < 60;
}

export function ProviderLogo({ id, label, size = 32, className }: { id: string; label?: string; size?: number; className?: string }) {
  const box = cn("inline-flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-[22%] ring-1 ring-black/5 dark:ring-white/10", className);
  const style = { width: size, height: size };
  if (id === "demo") {
    return (
      <span className={cn(box, "bg-foreground text-background")} style={style}>
        <LogoMark className="size-[62%]" />
      </span>
    );
  }
  if (OPENAI.has(id)) {
    return (
      <span className={cn(box, "bg-white text-black dark:bg-neutral-900 dark:text-white")} style={style} title={label}>
        <svg viewBox="0 0 24 24" className="size-[62%]" fill="currentColor" fillRule="evenodd" aria-hidden>
          <path d={OPENAI_PATH} />
        </svg>
      </span>
    );
  }
  const icon = ICONS[id];
  if (icon) {
    const blackish = dark(icon.hex);
    return (
      <span className={cn(box, blackish ? "bg-white text-black dark:bg-neutral-900 dark:text-white" : "bg-white")} style={style} title={label}>
        <svg viewBox="0 0 24 24" className="size-[58%]" fill={blackish ? "currentColor" : `#${icon.hex}`} aria-hidden>
          <path d={icon.path} />
        </svg>
      </span>
    );
  }
  const [letter, colour] = TILES[id] ?? [(label ?? id).slice(0, 1).toUpperCase(), "#3F3F46"];
  return (
    <span className={cn(box, "font-semibold text-white")} style={{ ...style, background: colour, fontSize: Math.round(size * (letter.length > 1 ? 0.34 : 0.46)) }} title={label}>
      {letter}
    </span>
  );
}
