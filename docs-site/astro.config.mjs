import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { noJsLightTheme } from "./scripts/no-js-light-theme.mjs";

const structuredData = JSON.stringify([
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "multix CLI documentation",
    url: "https://multix.zuey.me",
    inLanguage: ["en", "vi"],
  },
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "multix",
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS, Linux, Windows",
    url: "https://github.com/mrgoonie/multix-cli",
    description:
      "AI multimodal command-line interface for image, video, speech, music, document, and media workflows.",
  },
]);

const openSearchWithShortcut = `
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    document.querySelector("site-search button[data-open-modal]")?.click();
  }
});
// Picking a language in the docs counts as a choice, like the landing page's
// EN/VI links, so the home page stops sending a Vietnamese browser to /vi/.
document.addEventListener("change", (event) => {
  const select = event.target.closest?.("starlight-lang-select select");
  if (!select) return;
  try {
    localStorage.setItem("multix-lang", select.value.startsWith("/vi/") ? "vi" : "en");
  } catch {}
});
// Starlight labels the search button "Search" while it shows "Search Ctrl K";
// name it after what it shows so speech-input users can say the visible text.
// Runs after Starlight's module script has picked Ctrl or the Mac command key.
document.addEventListener("DOMContentLoaded", () => {
  const button = document.querySelector("site-search button[data-open-modal]");
  const keys = [...(button?.querySelectorAll("kbd kbd") ?? [])].map((key) => key.textContent).join(" ");
  if (button && keys) button.setAttribute("aria-label", \`\${button.getAttribute("aria-label")} \${keys}\`);
});
`;

export default defineConfig({
  site: "https://multix.zuey.me",
  output: "static",
  // Fills custom.css's no-JS light theme from the light rules of tokens.css and custom.css.
  vite: { plugins: [noJsLightTheme()] },
  integrations: [
    starlight({
      title: "multix",
      description:
        "Command reference for the multix AI multimodal CLI: images, video, speech, music, media, and document conversion.",
      // Starlight's own 404 route looks up a docs entry named 404 and Astro 7.3
      // warns when it is missing; src/pages/404.astro renders the same page.
      disable404Route: true,
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        vi: { label: "Tiếng Việt", lang: "vi" },
      },
      social: [
        {
          icon: "github",
          label: "multix-cli on GitHub",
          href: "https://github.com/mrgoonie/multix-cli",
        },
      ],
      head: [
        {
          tag: "script",
          attrs: { type: "application/ld+json" },
          content: structuredData,
        },
        { tag: "script", content: openSearchWithShortcut },
      ],
      sidebar: [
        {
          // The landing page owns "/", so the docs open on the install guide.
          label: "Start here",
          translations: { vi: "Bắt đầu" },
          items: [
            {
              label: "Install and configure",
              translations: { vi: "Cài đặt và cấu hình" },
              slug: "getting-started",
            },
          ],
        },
        {
          label: "Commands",
          translations: { vi: "Lệnh" },
          items: [
            { label: "Command overview", translations: { vi: "Tổng quan lệnh" }, slug: "commands" },
            {
              label: "Generate (all providers)",
              translations: { vi: "Generate (mọi provider)" },
              slug: "commands/generate",
            },
            {
              label: "Speech (all providers)",
              translations: { vi: "Speech (mọi provider)" },
              slug: "commands/speech",
            },
            { label: "Gemini", slug: "commands/gemini" },
            { label: "OpenAI", slug: "commands/openai" },
            { label: "MiniMax", slug: "commands/minimax" },
            { label: "OpenRouter", slug: "commands/openrouter" },
            { label: "Leonardo", slug: "commands/leonardo" },
            { label: "BytePlus", slug: "commands/byteplus" },
            { label: "Cloudflare", slug: "commands/cloudflare" },
            { label: "ElevenLabs", slug: "commands/elevenlabs" },
            { label: "Fish Audio", slug: "commands/fish" },
            { label: "VieNeu", slug: "commands/vieneu" },
            { label: "fal.ai", slug: "commands/fal" },
            { label: "WaveSpeedAI", slug: "commands/wavespeed" },
            { label: "Atlas Cloud", slug: "commands/atlascloud" },
            { label: "Replicate", slug: "commands/replicate" },
            { label: "Runway", slug: "commands/runway" },
            { label: "HeyGen", slug: "commands/heygen" },
            { label: "Sume", slug: "commands/sume" },
            { label: "TopView", slug: "commands/topview" },
            { label: "ToAPIs", slug: "commands/toapis" },
            { label: "IteraCompute", slug: "commands/iteracompute" },
            { label: "Meta", slug: "commands/meta" },
            {
              label: "Scenes (dialogue audio)",
              translations: { vi: "Scene (audio hội thoại)" },
              slug: "commands/scene",
            },
            {
              label: "Model and provider catalogue",
              translations: { vi: "Danh mục model và provider" },
              slug: "commands/catalog",
            },
            {
              // Served by the MCP Worker on the same host, not by this site.
              label: "Models and prices (web)",
              translations: { vi: "Model và giá (web)" },
              link: "https://multix.zuey.me/models",
            },
            {
              label: "Provider directory",
              translations: { vi: "Danh mục provider" },
              slug: "commands/providers",
            },
            {
              label: "Media and documents",
              translations: { vi: "Media và tài liệu" },
              slug: "commands/media-and-documents",
            },
            {
              label: "Prompt library",
              translations: { vi: "Thư viện prompt" },
              slug: "commands/prompt",
            },
          ],
        },
        {
          label: "Guides",
          translations: { vi: "Hướng dẫn" },
          items: [
            {
              label: "Remote MCP server",
              translations: { vi: "MCP server từ xa" },
              slug: "guides/mcp-server",
            },
            {
              label: "Self-hosted server",
              translations: { vi: "Server tự host" },
              slug: "guides/self-hosted-server",
            },
            {
              label: "REST API",
              translations: { vi: "REST API" },
              slug: "guides/rest-api",
            },
            {
              label: "Model presets",
              translations: { vi: "Preset model" },
              slug: "guides/model-presets",
            },
            {
              label: "Usage and budgets",
              translations: { vi: "Sử dụng và ngân sách" },
              slug: "guides/usage-and-budgets",
            },
            {
              label: "Media library",
              translations: { vi: "Thư viện media" },
              slug: "guides/media-library",
            },
            {
              label: "Prompt library on a server",
              translations: { vi: "Thư viện prompt trên server" },
              slug: "guides/prompt-library",
            },
            {
              label: "Video analysis and reuse",
              translations: { vi: "Phân tích video và tái sử dụng" },
              slug: "guides/video-analysis",
            },
            {
              label: "Library backups",
              translations: { vi: "Sao lưu thư viện" },
              slug: "guides/library-backups",
            },
            {
              label: "Provider routing",
              translations: { vi: "Định tuyến provider" },
              slug: "guides/provider-routing",
            },
            { label: "Workflows", translations: { vi: "Workflow" }, slug: "guides/workflows" },
          ],
        },
        {
          label: "Reference",
          translations: { vi: "Tham chiếu" },
          items: [
            {
              label: "Environment variables",
              translations: { vi: "Biến môi trường" },
              slug: "reference/environment",
            },
            {
              label: "Output and troubleshooting",
              translations: { vi: "Output và xử lý lỗi" },
              slug: "reference/output-and-troubleshooting",
            },
            {
              label: "For AI agents",
              translations: { vi: "Dành cho AI agent" },
              slug: "reference/for-ai-agents",
            },
          ],
        },
      ],
      components: {
        Footer: "./src/components/DocsFooter.astro",
        SiteTitle: "./src/components/starlight/SiteTitle.astro",
      },
      // Code frames are obsidian wells in both themes: one dark theme on a fixed
      // primitive background, so a light page without JS never shows dark syntax
      // colours on a light frame.
      expressiveCode: {
        themes: ["vitesse-black"],
        useStarlightUiThemeColors: false,
        styleOverrides: {
          borderColor: "var(--mx-line-strong)",
          borderRadius: "var(--mx-radius-lg)",
          codeBackground: "var(--mx-obsidian-2)",
          codeFontFamily: "var(--mx-font-mono)",
          uiFontFamily: "var(--mx-font-sans)",
          frames: {
            editorActiveTabBackground: "var(--mx-obsidian-2)",
            editorActiveTabIndicatorTopColor: "var(--mx-white)",
            editorTabBarBackground: "var(--mx-obsidian-1)",
            editorTabBarBorderBottomColor: "var(--mx-graphite-1)",
            terminalBackground: "var(--mx-obsidian-2)",
            terminalTitlebarBackground: "var(--mx-obsidian-1)",
            terminalTitlebarBorderBottomColor: "var(--mx-graphite-1)",
            terminalTitlebarForeground: "var(--mx-graphite-3)",
            terminalTitlebarDotsForeground: "var(--mx-graphite-2)",
            frameBoxShadowCssValue: "none",
            inlineButtonForeground: "var(--mx-graphite-4)",
            inlineButtonBorder: "var(--mx-graphite-1)",
            tooltipSuccessBackground: "var(--mx-white)",
            tooltipSuccessForeground: "var(--mx-obsidian-1)",
          },
        },
      },
      customCss: [
        "./src/styles/fonts.css",
        "./src/styles/tokens.css",
        "./src/styles/custom.css",
        "./src/styles/starlight-chrome.css",
        "./src/styles/starlight-content.css",
      ],
    }),
  ],
});
