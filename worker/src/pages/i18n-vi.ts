/** Vietnamese UI strings of the HTML pages; same entries as i18n-en.ts. */

import { escapeHtml } from "../http-responses.js";
import { AI_VI } from "./i18n-ai-vi.js";
import { BACKUPS_VI } from "./i18n-backups-vi.js";
import { COSTS_VI } from "./i18n-costs-vi.js";
import type { Messages } from "./i18n-en.js";
import { HISTORY_VI } from "./i18n-history-vi.js";
import { LIBRARY_VI } from "./i18n-library-vi.js";
import { PROMPTS_VI } from "./i18n-prompts-vi.js";
import { ROUTES_VI } from "./i18n-routes.js";
import { RUN_VI } from "./i18n-run-vi.js";
import { SEARCH_VI } from "./i18n-search-vi.js";
import { SHARE_VI } from "./i18n-share-vi.js";
import { TRASH_VI } from "./i18n-trash-vi.js";
import { USAGE_VI } from "./i18n-usage-vi.js";

/** Thời hạn link theo đơn vị nguyên lớn nhất, ví dụ "7 ngày" hoặc "90 phút". */
function durationText(seconds: number): string {
  const units: [number, string][] = [
    [86_400, "ngày"],
    [3_600, "giờ"],
    [60, "phút"],
  ];
  for (const [size, name] of units) {
    if (seconds % size === 0) return `${seconds / size} ${name}`;
  }
  return `${seconds} giây`;
}

export const VI: Messages = {
  langName: "Tiếng Việt",
  skipToContent: "Bỏ qua, tới nội dung",
  brandTag: "MCP",
  tagline: "Lớp đa phương thức cho các AI agent.",
  prefs: {
    theme: "Giao diện",
    language: "Ngôn ngữ",
    auto: "Tự động",
    light: "Sáng",
    dark: "Tối",
  },
  nav: {
    label: "Bảng điều khiển",
    overview: "Tổng quan",
    providerKeys: "Khóa nhà cung cấp",
    storage: "Lưu trữ R2",
    apiKeys: "Khóa API",
    clients: "Client đã kết nối",
    apiDocs: "Tài liệu API",
    dashboard: "Bảng điều khiển",
    openapi: "OpenAPI JSON",
    endpoints: "Endpoint",
    gettingStarted: "Bắt đầu",
    models: "Model và giá",
    usage: "Sử dụng & ngân sách",
  },
  account: {
    signedInAs: "Đăng nhập với",
    signOut: "Đăng xuất",
    signOutTitle: "Kết thúc phiên bảng điều khiển trên mọi thiết bị",
  },
  signIn: {
    title: "Bảng điều khiển multix MCP",
    heading: "Khóa của bạn, <em>agent của bạn</em>.",
    body: "Đăng nhập bằng GitHub để lưu khóa nhà cung cấp mà các MCP client của bạn dùng và xem client nào đang kết nối. Chỉ tài khoản được mời mới truy cập được.",
    button: "Đăng nhập bằng GitHub",
  },
  overview: {
    title: "Bảng điều khiển multix MCP",
    eyebrow: "Bảng điều khiển MCP",
    welcome: (login) => `Chào mừng, <em>${escapeHtml(login)}</em>`,
    lede: "Một MCP server từ xa cho ảnh, video, giọng nói và âm nhạc. Bạn dùng khóa nhà cung cấp của chính mình; agent gọi chúng qua multix.",
    setupHeading: "Thiết lập",
    done: "Xong",
    todo: "Cần làm",
    stepSignIn: "Đăng nhập bằng GitHub",
    stepSignInLocal: "Đăng nhập",
    stepSignInDone: (login) => `Đã đăng nhập với <strong>${escapeHtml(login)}</strong>.`,
    stepKey: "Thêm một khóa nhà cung cấp",
    stepKeyDone: (n) => `${n} nhà cung cấp đã sẵn sàng.`,
    stepKeyTodo: "Yêu cầu MCP dùng khóa của chính bạn. Hãy thêm khóa cho ít nhất một nhà cung cấp.",
    stepKeyLink: "Thêm khóa",
    stepConnect: "Dán URL MCP vào client của bạn",
    stepConnectBody:
      "Thêm URL MCP server này vào Claude, Cursor, VS Code hoặc client khác. Client sẽ mở trang này để đăng nhập và chấp thuận kết nối.",
    stepConnectDone: (n) => `${n} client đã kết nối.`,
    mcpUrlLabel: "URL MCP server",
    claudeCode: "Claude Code:",
    claudeCodeLabel: "lệnh Claude Code",
    statusHeading: "Trạng thái nhà cung cấp",
    statusReady: "Sẵn sàng",
    statusNotSet: "Chưa đặt",
    statusSummary: (ready, total) => `${ready}/${total} nhà cung cấp sẵn sàng`,
    statProviders: "Nhà cung cấp sẵn sàng",
    statStorage: "Lưu trữ R2",
    statStorageOn: "Đã cấu hình",
    statStorageOff: "Chưa cấu hình",
    statApiKeys: "Khóa API",
    statClients: "Client đã kết nối",
  },
  providerKeys: {
    heading: "Khóa nhà cung cấp",
    intro:
      "Khóa được mã hóa khi lưu và chỉ dùng cho yêu cầu MCP của chính bạn. Giá trị đã lưu không bao giờ hiển thị lại. Thay đổi có thể mất tới một phút để tới mọi vùng.",
    getKey: "Lấy khóa",
    savedCount: (n) => `Đã lưu ${n}`,
    notSet: "Chưa đặt",
    savedAt: (date) => `Lưu lúc ${escapeHtml(date)}`,
    remove: "Xóa",
    save: "Lưu",
    replace: "Thay giá trị đã lưu",
    paste: "Dán giá trị",
    apiKey: "Khóa API",
    alternative: (primary) => `Tên thay thế, chỉ được đọc khi ${escapeHtml(primary)} chưa được đặt`,
    labels: {
      REPLICATE_API_TOKEN: "API token",
      RUNWAYML_API_SECRET: "API secret",
      CLOUDFLARE_ACCOUNT_ID: "Account ID",
      CLOUDFLARE_API_TOKEN: "API token (quyền Workers AI)",
      CLOUDFLARE_AI_GATEWAY_ID: "AI Gateway ID (không bắt buộc)",
      TOPVIEW_UID: "Topview UID (id tài khoản gửi kèm key)",
    },
  },
  storage: {
    heading: "Lưu trữ đầu ra",
    intro:
      'Bucket của riêng bạn cho các tệp mà job MCP tạo ra: Cloudflare R2 (nhập account ID) hoặc bất kỳ dịch vụ tương thích S3 nào như AWS S3, Backblaze B2 hay MinIO (nhập endpoint https công khai thay cho account ID). Dùng thông tin đăng nhập có quyền đọc và ghi object trên bucket này. Khi lưu, hệ thống liệt kê bucket rồi ghi và xóa một object rỗng <span class="mono">.multix-probe-*</span>; nếu một bước kiểm tra thất bại thì không có gì được lưu. Thông tin đăng nhập đã lưu được mã hóa và không bao giờ hiển thị lại.',
    notConfigured: "Chưa cấu hình",
    notConfiguredBody:
      "Đầu ra dạng tệp của job MCP cần một bucket; nếu không có, chỉ trả về văn bản và URL của nhà cung cấp.",
    configured: "Đã cấu hình",
    bucketLine: (bucket, prefix) =>
      `Bucket <span class="mono">${escapeHtml(bucket)}</span>, thư mục <span class="mono">${escapeHtml(prefix)}/</span>`,
    publicLinks: (url) =>
      `Đầu ra có URL công khai dưới <span class="mono">${escapeHtml(url)}</span>.`,
    presignedLinks: (seconds) =>
      `Đầu ra có link ký sẵn, hiệu lực ${durationText(seconds)}. multix không bao giờ xóa đầu ra; hãy đặt lifecycle rule trên bucket để chúng hết hạn.`,
    r2Line: "Cloudflare R2.",
    endpointLine: (host) =>
      `Endpoint tương thích S3 <span class="mono">${escapeHtml(host)}</span>.`,
    remove: "Xóa",
    accountId: "Cloudflare account ID (R2; để trống khi nhập endpoint)",
    endpoint: "Endpoint tương thích S3 (dịch vụ khác; https, tên miền công khai, không có path)",
    region: "Region (chỉ cho endpoint; mặc định us-east-1)",
    addressing: "Kiểu địa chỉ bucket (chỉ cho endpoint)",
    addressingPath: "Path-style (https://host/bucket/key)",
    addressingVirtual: "Virtual-hosted (https://bucket.host/key)",
    linkExpiry: (max) =>
      `Thời hạn link ký sẵn tính bằng giây (không bắt buộc, 60–${max}, mặc định ${max} = 7 ngày)`,
    accessKeyId: "Access key ID",
    secretAccessKey: "Secret access key",
    bucket: "Tên bucket",
    prefix: (fallback) =>
      `Đường dẫn thư mục (không bắt buộc, mặc định <span class="mono">${escapeHtml(fallback)}</span>; đầu ra nằm ở <span class="mono">&lt;path&gt;/&lt;account&gt;/&lt;job&gt;/</span>)`,
    publicBaseUrl: "URL gốc công khai (không bắt buộc, tên miền https riêng hoặc r2.dev)",
    checkAndSave: "Kiểm tra và lưu",
    checkAndReplace: "Kiểm tra và thay thế",
  },
  apiKeys: {
    heading: "Khóa API",
    intro: (origin) =>
      `Dành cho REST API (<a href="/api/docs">tài liệu</a>, URL gốc <span class="mono">${escapeHtml(origin)}/api/v1</span>). Một khóa hoạt động thay tài khoản của bạn trong phạm vi các quyền bạn chọn. Chỉ lưu bản băm. Việc đổi quyền hoặc thu hồi khóa có thể mất khoảng một phút để có hiệu lực ở mọi nơi.`,
    none: "Chưa có khóa API nào.",
    created: (date) => `Tạo lúc ${escapeHtml(date)}`,
    revoke: "Thu hồi",
    namePlaceholder: "Tên khóa, ví dụ laptop hoặc CI",
    nameLabel: "Tên khóa",
    create: "Tạo khóa API",
    limit: (max) => `Bạn đã có tối đa ${max} khóa; hãy thu hồi một khóa để tạo khóa mới.`,
    newHeading: (name) => `Đã tạo khóa API: ${escapeHtml(name)}`,
    newBody:
      "Hãy sao chép ngay. Khóa chỉ hiển thị một lần; nếu làm mất, hãy thu hồi và tạo khóa khác. Đừng tải lại trang này: việc đó gửi lại biểu mẫu và tạo thêm một khóa.",
    newLabel: "khóa API mới",
    scopes: "Quyền",
    noScopes: "không có",
    scopesLegend: "Quyền của khóa mới (chọn ít nhất một quyền)",
    editScopes: "Chỉnh quyền",
    editScopesLegend: "Chọn ít nhất một quyền. Bỏ chọn để gỡ quyền đó khỏi khóa.",
    saveScopes: "Lưu quyền",
    scopeHelp: {
      account: "khóa nhà cung cấp, lưu trữ và khóa API",
      jobs: "danh mục, review model, job và sự kiện job: tiêu tín dụng nhà cung cấp",
      skills: "soạn, phát hành và chia sẻ skill",
      workflows: "xem workflow, bắt đầu, đọc và hủy lượt chạy, rút lại cấp quyền",
      "workflows:authorize":
        "cấp quyền cho workflow của skill chi tiêu qua khóa của bạn; chỉ dùng cho khóa do chính bạn giữ",
      usage: "xem mức dùng, chi phí, ngân sách, hoạt động và số dư",
      "usage:import": "thêm lượt chạy CLI trên máy (multix history sync), ngoài ra không gì khác",
      "usage:manage":
        "sửa ngân sách, chỉnh chi phí, làm mới số dư và xóa bản ghi sử dụng; đừng cấp cho khóa của agent",
      "library:read": "xem danh sách và mở tệp trong thư viện media",
      "library:write": "thêm, gắn nhãn và sắp xếp tệp trong thư viện media",
      "library:share":
        "tạo và tắt liên kết công khai, cho phép bất kỳ ai mở tệp trong thư viện media của bạn",
      "library:purge":
        "xóa hẳn tệp trong thùng rác của thư viện khỏi bucket; đừng cấp cho khóa của agent",
      "library:ai":
        "chạy mô tả bằng AI và tìm theo ý nghĩa trong thư viện, trong ngân sách bạn đặt: gửi nội dung tệp và câu tìm cho nhà cung cấp AI và tiêu tín dụng ở đó",
    },
  },
  clients: {
    heading: "MCP client đã kết nối",
    none: "Chưa có MCP client nào kết nối.",
    connectedAt: (date) => `Kết nối lúc ${escapeHtml(date)}`,
    disconnect: "Ngắt kết nối",
  },
  consent: {
    title: (client) => `Cấp quyền cho ${client}`,
    heading: (client) => `Cho phép <em>${escapeHtml(client)}</em> dùng multix?`,
    publishedBy: (domain) => `Phát hành bởi <strong>${escapeHtml(domain)}</strong>.`,
    unverified: "Ứng dụng này tự đăng ký; tên của nó chưa được xác minh.",
    sendsTo: (host) => `Quyền truy cập sẽ được gửi tới <strong>${escapeHtml(host)}</strong>.`,
    loopback:
      "<strong>Quyền truy cập sẽ được gửi tới một ứng dụng trên máy tính của bạn.</strong> Chỉ tiếp tục nếu bạn vừa bắt đầu kết nối từ ứng dụng đó.",
    costs:
      "Ứng dụng sẽ có thể tạo ảnh và video bằng các khóa nhà cung cấp đã lưu trong tài khoản của bạn, việc này có thể tốn phí ở các nhà cung cấp đó.",
    share: "Cho phép ứng dụng tạo cả liên kết công khai tới tệp trong thư viện của tôi",
    shareHelp: "Ai có liên kết như vậy đều mở được tệp. Bạn có thể tắt liên kết trong thư viện.",
    scopes: "Phạm vi:",
    notYou: (login) =>
      `Đăng nhập với <strong>${escapeHtml(login)}</strong>. Không phải bạn? <a href="/dashboard">Mở bảng điều khiển</a> và đăng xuất trước.`,
    allow: "Cho phép",
    deny: "Từ chối",
  },
  models: {
    title: "multix: model và giá",
    heading: "Model và <em>giá</em>",
    lede: "Mọi model multix chạy được, chia theo tác vụ, kèm giá của từng provider. Ưu tiên bảng giá multix đã verify, sau đó là giá provider công bố trong listing model trực tiếp, rồi đến giá của OpenRouter cho cùng model (gắn nhãn Giá OpenRouter); nếu không có nguồn nào, dòng đó dẫn link tới trang giá của provider.",
    search: "Tìm model, tên, provider, family hoặc command",
    anyProvider: "Mọi provider",
    sortLabel: "Sắp xếp",
    sorts: {
      name: "Tên",
      provider: "Provider",
      price: "Giá theo đơn vị",
      released: "Ngày ra mắt (mới nhất)",
      checked: "Ngày kiểm giá (mới nhất)",
    },
    kindLabel: "Nguồn",
    anySource: "Mọi nguồn",
    priceLabel: "Giá",
    anyPrice: "Tất cả",
    priceVerified: "Bảng giá multix",
    priceListed: "Chỉ có listing provider",
    priceOpenRouter: "Giá OpenRouter",
    priceUnknown: "Không rõ",
    unitLabel: "Đơn vị",
    anyUnit: "Mọi đơn vị",
    usdLabel: "USD mỗi đơn vị",
    releasedLabel: "Ra mắt",
    runLabel: "multix chạy được",
    anyRun: "Tất cả",
    listsTitle: "Danh sách model của provider",
    listsNote:
      "Model đọc từ chính danh sách của provider. Có trong danh sách không có nghĩa là đã verify: nhãn trên mỗi dòng cho biết multix có chạy được không. Khi đọc lỗi, bản tốt gần nhất được giữ tối đa 7 ngày.",
    listCount: (n: number) => `${n} model media`,
    listPartial: "đọc chưa đủ",
    quotesTitle: "Giá từ bên thứ ba",
    quotesNote:
      "Giá do một dự án khác thu thập từ trang của các provider. multix chưa verify và không dùng chúng cho ước tính, ngân sách hay hoá đơn; mở một dòng để xem.",
    quotesCredit: "Giá do",
    quotesRead: (at) => `đọc lúc ${at}`,
    quotesDated: (on) => `feed ghi ngày ${on}`,
    quotesOld: "hơn một tuần chưa cập nhật",
    from: "từ",
    to: "đến",
    reset: "Xoá bộ lọc",
    liveAt: (at: string) => `Giá trực tiếp từ provider đọc lúc ${escapeHtml(at)}.`,
    liveNone: "Hiện không đọc được giá trực tiếp từ provider; chỉ hiện bảng giá multix.",
    sourcesTitle: "Nguồn giá trực tiếp",
    json: "JSON",
    howTo:
      "Giá theo các đơn vị khác nhau (giây video, ký tự, request, token) không so sánh chéo được; sắp xếp theo giá sẽ gom theo đơn vị trước. Giá không rõ không bao giờ hiện là $0.",
    client: {
      all: "Tất cả",
      tasks: {
        image: "Tạo ảnh",
        "image-edit": "Sửa ảnh (ảnh sang ảnh)",
        video: "Tạo video (văn bản sang video)",
        "image-to-video": "Ảnh sang video",
        "video-edit": "Sửa và lồng tiếng video",
        "avatar-video": "Video avatar",
        lipsync: "Khớp môi (lip-sync)",
        upscale: "Nâng độ phân giải",
        speech: "Giọng nói (TTS)",
        transcription: "Chuyển giọng nói thành văn bản (STT)",
        music: "Nhạc",
        sfx: "Hiệu ứng âm thanh",
        voice: "Thiết kế, nhân bản và tách giọng",
        "3d": "3D",
        analysis: "Phân tích",
        document: "Tài liệu",
        other: "Model media khác",
      },
      runs: {
        verified: "multix đã verify",
        runnable: "chạy được, chưa verify",
        schema_unread: "chưa đọc schema",
        discovery_only: "chỉ liệt kê",
      },
      retires: "ngừng ngày {on}",
      deprecated: "đã deprecated",
      notListed: "không còn trong danh sách",
      schemaHint: "Input và giới hạn:",
      meters: {
        output_video_seconds: "giây video",
        characters: "ký tự",
        input_audio_seconds: "giây audio đầu vào",
        output_audio_seconds: "giây audio đầu ra",
        requests: "request",
        images: "ảnh",
        video_tokens: "video token",
        input_tokens: "input token",
        output_tokens: "output token",
      },
      col: {
        model: "Model",
        provider: "Provider",
        price: "Giá",
        source: "Nguồn giá",
        released: "Ra mắt",
      },
      kinds: {
        verified: "multix đã verify",
        catalog: "bảng giá multix",
        listed: "listing của provider",
        command: "chỉ có command",
      },
      problems: {
        no_price: "không rõ giá",
        unverified: "giá chưa verify",
        stale: "giá đã cũ",
        no_window: "không có giá hiệu lực hôm nay",
      },
      unknown: "không rõ giá",
      checkProvider: "xem trên provider",
      unitNotStated: "listing không ghi đơn vị",
      listedNote: "giá provider niêm yết, multix chưa verify",
      fallbackTag: "Giá OpenRouter",
      fallbackNote: "giá của OpenRouter cho {id}, không phải giá của chính provider",
      fallbackDetail:
        "Chưa rõ giá của chính provider, nên đây là số liệu của OpenRouter cho cùng model, theo đơn vị của OpenRouter. multix không dùng chúng cho ngân sách hay hoá đơn.",
      fallbackPage: "Trang model trên OpenRouter:",
      quotesTag: "giá bên thứ ba",
      quotesDetail: "multix chưa verify, không bao giờ dùng cho ngân sách hay hoá đơn. Nguồn:",
      quotesUnits: { second_of_video: "giây video", image: "ảnh" },
      quotesConverted: "feed quy đổi từ: {text}",
      quotesStarting: "giá khởi điểm",
      quotesNoUsd: "không có giá USD: {text}",
      quotesAudio: { on: "có âm thanh", off: "không âm thanh", unknown: "không ghi về âm thanh" },
      quotesPromo: "khuyến mãi",
      quotesConfirmed: "xác nhận {on}",
      quotesCard: "bảng giá multix cho cùng cấu hình: {usd}",
      listedDetail:
        "Số liệu lấy từ listing model trực tiếp của provider, theo đơn vị của provider. multix không dùng chúng cho ngân sách hay hoá đơn.",
      commandDetail: "multix chạy qua",
      providerPage: "Trang giá của provider:",
      current: "đang áp dụng",
      estimated: "ước tính",
      list: "giá niêm yết",
      checkedOn: "Kiểm",
      configs: "{n} mức giá theo cấu hình",
      groupCount: "{n} model · {p} có giá",
      stats:
        "Hiện {shown} / {total} · {priced} có giá · chọn một dòng để xem giá, cấu hình và nguồn",
      empty: "Không có model nào khớp bộ lọc.",
    },
  },
  apiDocs: {
    title: "multix REST API",
    heading: "multix <em>REST API</em>",
    baseUrl: "URL gốc",
    spec: "đặc tả cho máy đọc:",
    createKeys: "tạo khóa tại",
    exportLabel: "lệnh export",
    exportCommand: "export MULTIX_API_KEY='dán khóa từ /dashboard vào đây'",
    errors:
      'Lỗi trả về dạng JSON: <span class="mono">{"error":{"code":"bad_request","message":"…"}}</span>. Các yêu cầu dùng chung giới hạn tốc độ theo tài khoản với endpoint MCP.',
    endpoints: "Endpoint",
    example: (operation) => `ví dụ ${operation}`,
  },
  copy: {
    copy: (label) => `Sao chép ${label}`,
    title: "Sao chép",
    copied: "Đã sao chép",
    failed: "Sao chép thất bại: văn bản đã được chọn, hãy tự sao chép",
  },
  localAuth: {
    loginTitle: "Đăng nhập multix MCP",
    loginHeading: "Đăng nhập",
    loginBody: "Đăng nhập bằng tên người dùng và mật khẩu của tài khoản trên server này.",
    username: "Tên người dùng",
    password: "Mật khẩu",
    signIn: "Đăng nhập",
    withGithub: "Đăng nhập bằng GitHub",
    invalidCredentials: "Tên người dùng hoặc mật khẩu không đúng.",
    needsSetup: "Chưa có tài khoản quản trị.",
    setupLink: "Tạo tài khoản quản trị",
    setupTitle: "Tạo tài khoản quản trị",
    setupBody:
      "Trang này chỉ dùng được một lần. Nhập bootstrap token từ cấu hình hoặc log khởi động của server, rồi chọn tên người dùng và mật khẩu cho quản trị viên.",
    bootstrapToken: "Bootstrap token",
    confirmPassword: "Xác nhận mật khẩu",
    usernameHint:
      "3–32 ký tự gồm chữ thường, chữ số, dấu chấm, gạch dưới hoặc gạch ngang, bắt đầu bằng chữ cái hoặc chữ số.",
    passwordHint: "12–256 ký tự.",
    createAdmin: "Tạo quản trị viên và đăng nhập",
    badToken: "Bootstrap token không hợp lệ.",
    badUsername:
      "Tên người dùng phải gồm 3–32 ký tự chữ thường, chữ số, dấu chấm, gạch dưới hoặc gạch ngang, bắt đầu bằng chữ cái hoặc chữ số.",
    badPassword: "Mật khẩu phải dài 12–256 ký tự.",
    passwordMismatch: "Hai mật khẩu không khớp.",
    setPasswordTitle: "Đặt mật khẩu",
    setPasswordBody:
      "Liên kết này chỉ dùng được một lần và hết hạn 15 phút sau khi được cấp. Chọn tên người dùng và mật khẩu bạn sẽ dùng để đăng nhập.",
    setPasswordSubmit: "Lưu và đăng nhập",
    linkInvalidTitle: "Liên kết không hợp lệ",
    linkInvalid:
      "Liên kết đặt mật khẩu này không hợp lệ: nó đã được dùng, đã bị thay bằng liên kết mới hơn hoặc đã hết hạn. Gửi lại yêu cầu nhận chủ sở hữu (owner claim) để có liên kết mới.",
    usernameTaken: "Tên người dùng này đã được dùng. Hãy chọn tên khác.",
  },
  messages: {
    back: "Quay lại bảng điều khiển",
    authorizationFailed: "Cấp quyền thất bại",
    unverifiedApp: "Không xác minh được ứng dụng này.",
    signedOut: "Đã đăng xuất",
    signedOutBody: "Phiên của bạn đã kết thúc. Hãy bắt đầu kết nối lại từ MCP client.",
    signInExpired: "Liên kết đăng nhập hết hạn",
    signInExpiredBody:
      "Liên kết đăng nhập này đã hết hạn hoặc được mở trong trình duyệt khác. Hãy bắt đầu lại.",
    signInCancelled: "Đã hủy đăng nhập",
    signInCancelledBody: "Đăng nhập GitHub đã bị hủy.",
    signInFailed: "Đăng nhập thất bại",
    signInNoCode: "GitHub không trả về mã cấp quyền.",
    signInError: "Không thể hoàn tất đăng nhập GitHub. Vui lòng thử lại.",
    notInvited: "Chưa được mời",
    notInvitedBody: (login) =>
      `Tài khoản GitHub ${login} không có trong danh sách truy cập của server này.`,
  },
  usage: USAGE_VI,
  library: LIBRARY_VI,
  run: RUN_VI,
  history: HISTORY_VI,
  costs: COSTS_VI,
  backups: BACKUPS_VI,
  ai: AI_VI,
  search: SEARCH_VI,
  prompts: PROMPTS_VI,
  share: SHARE_VI,
  trash: TRASH_VI,
  routes: ROUTES_VI,
  notices: {
    "balances-refreshed": "Đã làm mới số dư.",
    "balances-failed": "Không làm mới được số dư. Hãy thử lại sau.",
    "budget-created": "Đã tạo ngân sách.",
    "budget-updated": "Đã lưu ngân sách.",
    "budget-deleted": "Đã xóa ngân sách.",
    "budget-not-found": "Không tìm thấy ngân sách đó; có thể đã bị xóa.",
    "debug-on": "Đã bật ghi log gỡ lỗi trong 7 ngày.",
    "debug-off": "Đã tắt ghi log gỡ lỗi và xóa các log đã giữ.",
    adjusted: "Đã thêm điều chỉnh.",
    "library-added": "Đã thêm file vào thư viện.",
    "prompt-saved": "Đã lưu prompt.",
    "prompt-deleted": "Đã xóa prompt.",
    "cost-alert-saved": "Đã tạo cảnh báo.",
    "cost-alert-deleted": "Đã xóa cảnh báo.",
    "recovery-key-saved": "Các bản sao lưu giờ dùng khóa này.",
    "ai-started": "Đã bắt đầu. Lượt này tự chạy; tải lại trang để xem tiến độ.",
    "ai-changed": "Đã thực hiện.",
    "ai-cleared": "Đã xóa những gì AI viết. Phần bạn viết vẫn còn.",
    "backup-created": "Đã sao lưu.",
    "backup-deleted": "Đã xóa bản sao lưu. File media vẫn còn nguyên.",
    "backup-restored":
      "Đã khôi phục. Hệ thống đang tìm các file; tải lại trang này để xem tiến độ.",
    "restore-checking": "Đang tìm lại các file; tải lại trang này để xem tiến độ.",
    "library-saved": "Đã lưu.",
    "library-not-reused":
      "Không có kết quả giống hệt nào từ trước để trả lại, nên đây là một lần chạy mới.",
    "folder-saved": "Đã lưu thư mục.",
    "folder-deleted": "Đã bỏ thư mục. Những gì bên trong được chuyển lên một cấp.",
    "project-saved": "Đã lưu dự án.",
    "project-deleted": "Đã bỏ dự án. Các file vẫn ở trong thư viện.",
    "collection-saved": "Đã lưu bộ sưu tập.",
    "collection-deleted": "Đã bỏ bộ sưu tập. Các file vẫn ở trong thư viện.",
    "library-trashed": "Đã chuyển vào thùng rác. Bạn có thể khôi phục từ đó.",
    "library-restored": "Đã khôi phục vào thư viện.",
    "library-purged": "Đã xóa hẳn.",
    "library-policy-saved": "Đã lưu quy tắc.",
    "library-checking": "Đang kiểm tra bucket. Việc này có thể mất vài phút.",
    "share-revoked": "Đã tắt liên kết. Liên kết này không còn mở được gì nữa.",
    "usage-deleted": "Đã xóa dữ liệu sử dụng.",
    "usage-not-confirmed": "Chưa xóa gì: hãy đánh dấu ô xác nhận trước.",
    saved: "Đã lưu khóa.",
    removed: "Đã xóa khóa.",
    disconnected: "Đã ngắt kết nối client. Client phải đăng nhập lại để dùng tài khoản của bạn.",
    invalid: "Giá trị chưa được lưu: phải dài 1–1024 ký tự, không có khoảng trắng hay xuống dòng.",
    "api-key-revoked": "Đã thu hồi khóa API. Khóa có thể còn hoạt động tối đa một phút.",
    "api-key-scopes-updated":
      "Đã lưu quyền của khóa API. Thay đổi có thể mất khoảng một phút để có hiệu lực ở mọi nơi.",
    "api-key-scopes-stale":
      "Quyền của khóa này đã thay đổi. Hãy tải lại trang và kiểm tra các quyền trước khi lưu lại.",
    "api-key-not-found": "Không tìm thấy khóa API. Có thể khóa đã bị thu hồi.",
    "api-key-invalid-name": "Chưa tạo khóa API: tên phải dài 1–64 ký tự in được.",
    "api-key-limit": "Chưa tạo khóa API: hãy thu hồi một khóa trước, mỗi tài khoản có tối đa 10.",
    "api-key-invalid-scopes": "Hãy chọn ít nhất một quyền trong danh sách.",
    "r2-saved":
      "Đã lưu cấu hình lưu trữ đầu ra. Quyền truy cập đã được kiểm tra bằng liệt kê, tải lên và xóa.",
    "r2-removed": "Đã xóa cấu hình lưu trữ đầu ra.",
    "r2-invalid-account":
      "Chưa lưu cấu hình lưu trữ: hãy nhập hoặc Cloudflare account ID gồm 32 ký tự thập lục phân, hoặc một endpoint tương thích S3, không nhập cả hai.",
    "r2-invalid-endpoint":
      "Chưa lưu cấu hình lưu trữ: endpoint phải là URL https có tên miền công khai, không có địa chỉ IP, cổng, path, query hay thông tin đăng nhập.",
    "r2-invalid-region":
      "Chưa lưu cấu hình lưu trữ: region chỉ được dùng chữ thường, chữ số và dấu gạch ngang; R2 chỉ chấp nhận auto.",
    "r2-invalid-addressing":
      "Chưa lưu cấu hình lưu trữ: kiểu địa chỉ phải là path-style hoặc virtual-hosted; R2 chỉ chấp nhận path-style.",
    "r2-invalid-expiry":
      "Chưa lưu cấu hình lưu trữ: thời hạn link phải là số giây nguyên từ 60 đến 604800.",
    "r2-endpoint-not-public":
      "Chưa lưu cấu hình lưu trữ: endpoint không phân giải được, hoặc trỏ tới địa chỉ riêng hay địa chỉ dành riêng.",
    "r2-invalid-keys":
      "Chưa lưu cấu hình lưu trữ: access key ID phải gồm 16–128 chữ cái hoặc chữ số và secret dài 16–1024 ký tự, không có khoảng trắng.",
    "r2-invalid-bucket":
      "Chưa lưu cấu hình lưu trữ: tên bucket phải gồm 3–63 chữ thường, chữ số hoặc dấu gạch ngang (dấu chấm chỉ dùng được với path-style trên endpoint).",
    "r2-invalid-url":
      "Chưa lưu cấu hình lưu trữ: URL gốc công khai phải là URL https, không có query string hay fragment.",
    "r2-invalid-prefix":
      "Chưa lưu cấu hình lưu trữ: đường dẫn thư mục chỉ được dùng chữ cái, chữ số, dấu chấm, gạch dưới, gạch ngang và gạch chéo (không có đoạn . hay .., tối đa 256 ký tự).",
    "r2-denied":
      "Chưa lưu cấu hình lưu trữ: dịch vụ lưu trữ từ chối thông tin đăng nhập. Hãy kiểm tra cặp khóa và token có bao gồm bucket này.",
    "r2-no-bucket": "Chưa lưu cấu hình lưu trữ: bucket không tồn tại với thông tin đăng nhập đó.",
    "r2-read-only":
      "Chưa lưu cấu hình lưu trữ: token đọc được bucket nhưng không ghi được. Hãy dùng thông tin đăng nhập có quyền đọc và ghi object (R2: Object Read & Write).",
    "r2-no-delete":
      "Chưa lưu cấu hình lưu trữ: token tải lên được nhưng không xóa được object thử. Hãy dùng thông tin đăng nhập có quyền đọc và ghi object (R2: Object Read & Write).",
    "r2-unreachable":
      "Chưa lưu cấu hình lưu trữ: không kết nối được tới dịch vụ lưu trữ. Hãy thử lại.",
    "r2-error":
      "Chưa lưu cấu hình lưu trữ: dịch vụ lưu trữ trả về lỗi không mong đợi. Hãy thử lại.",
  },
};
