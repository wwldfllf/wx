const baseUrl = process.env.SMOKE_BASE_URL || "http://localhost:4173";

const illustrationFiles = ["idea-garden.svg", "quiet-arch.svg", "olive-study.svg", "low-tide.svg"];

const [home, styles, editorial, app, illustrations, capabilities, videoResponse] = await Promise.all([
  readText(`${baseUrl}/`),
  readText(`${baseUrl}/styles.css`),
  readText(`${baseUrl}/editorial.css`),
  readText(`${baseUrl}/app.js`),
  Promise.all(illustrationFiles.map((file) => readIllustration(`${baseUrl}/assets/atelier/${file}`))),
  readJson(`${baseUrl}/api/capabilities`),
  fetch(`${baseUrl}/api/video/capabilities`)
]);

const checks = {
  hasTitle: home.includes("<title>灵感画室</title>"),
  hasWelcomeScene:
    home.includes('id="welcomeExperience"') &&
    home.includes('id="startStudioButton"') &&
    home.includes('class="welcome-reference-art"'),
  hasAtelierIllustrations:
    illustrationFiles.every((file, index) => home.includes(`src="/assets/atelier/${file}"`) && illustrations[index]) &&
    !home.includes('src="/assets/studio-cobalt-vase.jpg"'),
  hasWelcomePages:
    ["Home", "Explore", "Gallery", "Pricing", "About"].every((name) =>
      home.includes(`id="welcomePage${name}"`)
    ) &&
    (home.match(/class="gallery-item/g) || []).length >= 6,
  hasNoTopStartButton:
    !home.includes('id="welcomeGetStarted"') && !home.includes('id="welcomeCanvas"'),
  hasNoWelcomeDialog:
    !home.includes('id="welcomeQuickForm"') && !home.includes('id="welcomePrompt"'),
  hasChineseWelcome:
    home.includes("把想象") && home.includes("变成画面") &&
    home.includes("开始创作") && home.includes("试用提示词"),
  hasStudioScene: home.includes('id="studioExperience"'),
  hasNoApiKeyInput: !home.includes('id="apiKey"') && !home.includes('name="api_key"'),
  hasPrompt: home.includes('id="prompt"'),
  hasUpload: home.includes('id="imageInput" name="image" type="file" multiple') && home.includes('id="referencePreview"'),
  hasResultStage: home.includes('id="resultStage"'),
  hasCustomSizeMenu:
    home.includes('id="sizeMenuButton"') &&
    home.includes('id="sizeMenuList"') &&
    app.includes('createParameterMenu("size",'),
  hasVideoPreview: /id="videoPlatformTab"[\s\S]*?data-platform="video"\s+disabled/.test(home) && home.includes("暂未开放"),
  hasSharedParameterMenus: ["size", "resolution", "quality", "format", "model"].every((name) =>
    home.includes(`id="${name}MenuList"`) && app.includes(`createParameterMenu("${name}",`)
  ),
  hasResolution: home.includes('id="resolutionField"') && app.includes("resolutionPresets("),
  hasEditorialHome: home.includes('id="studioCases"') && (home.match(/data-preset-size=/g) || []).length === 3,
  hasCustomSize: home.includes('id="customDimensions"') && home.includes('id="customWidth"') && home.includes('id="customHeight"'),
  hasThemePicker: (home.match(/data-theme-picker/g) || []).length === 2 && editorial.includes('data-theme="dark"'),
  hasStarterCases: (home.match(/data-prompt-preset=/g) || []).length >= 6,
  hasVersionedAssets:
    home.includes("app.js?v=20261201-multi-reference") &&
    home.includes("styles.css?v=20261127-studio-motion") &&
    home.includes("editorial.css?v=20261201-multi-reference") &&
    !home.includes("welcome-scene.js"),
  hasMobileLayout: styles.includes("@media (max-width: 560px)"),
  hasQuietTheme: editorial.includes("--atelier-display") && editorial.includes("prefers-reduced-motion: reduce") && editorial.includes('[data-theme="dark"]'),
  hasEditorialMotion: home.includes('class="editorial-print"') && editorial.includes("atelier-print-reveal") &&
    editorial.includes("atelier-turn-out") && app.includes("syncEditorialCaseReveals"),
  usesBackendStream: app.includes('fetch("/api/generate-stream"'),
  hasNoPublicUpstream:
    !app.includes("api.codeyu.shop") &&
    !app.includes("ark.cn-beijing.volces.com") &&
    !app.includes("Authorization"),
  defaultModel: capabilities.defaultModel,
  models: capabilities.models?.map((model) => model.id) || [],
  imageSizes: capabilities.models?.[0]?.sizes || [],
  formats: capabilities.models?.[0]?.formats || [],
  customSize: capabilities.models?.[0]?.customSize || null,
  videoStatus: videoResponse.status
};

if (!checks.hasAtelierIllustrations) {
  throw new Error("首屏或案例缺少新版插画资源。");
}

if (
  !checks.hasTitle ||
  !checks.hasWelcomeScene ||
  !checks.hasWelcomePages ||
  !checks.hasNoTopStartButton ||
  !checks.hasNoWelcomeDialog ||
  !checks.hasChineseWelcome ||
  !checks.hasStudioScene ||
  !checks.hasNoApiKeyInput ||
  !checks.hasPrompt ||
  !checks.hasUpload ||
  !checks.hasResultStage ||
  !checks.hasCustomSizeMenu ||
  !checks.hasVideoPreview || !checks.hasSharedParameterMenus || !checks.hasResolution || !checks.hasEditorialHome ||
  !checks.hasCustomSize || !checks.hasThemePicker || !checks.hasStarterCases
) {
  throw new Error("首页缺少关键 UI 节点。");
}

if (!checks.hasVersionedAssets) {
  throw new Error("首页没有使用带版本号的 JS/CSS 资源。");
}

if (!checks.hasMobileLayout) {
  throw new Error("样式缺少移动端布局。");
}

if (!checks.hasQuietTheme || !checks.hasEditorialMotion) {
  throw new Error("未加载工作台的新主题或减少动效设置。");
}

if (!checks.usesBackendStream || !checks.hasNoPublicUpstream) {
  throw new Error("前端没有使用安全的后端流式生成通道。");
}

if (checks.videoStatus !== 404) throw new Error("视频 API 未关闭。");
if (!checks.models.includes(checks.defaultModel) || !checks.imageSizes.includes("1536x1024")) {
  throw new Error("图片模型配置无效。");
}
if (!["png", "jpeg", "webp"].every((f) => checks.formats.includes(f))) throw new Error("下载格式不完整。");
if (checks.defaultModel === "gpt-image-2.6" && (!checks.customSize || !checks.imageSizes.includes("1024x768"))) {
  throw new Error("2.6 自定义尺寸或常用比例未开放。");
}

console.log(JSON.stringify(checks, null, 2));

async function readText(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.text();
}

async function readIllustration(url) {
  const response = await fetch(url);
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/svg+xml")) return false;
  const svg = await response.text();
  return /^<svg\b/.test(svg) && svg.includes("viewBox=") && svg.trimEnd().endsWith("</svg>");
}

async function readJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.json();
}
