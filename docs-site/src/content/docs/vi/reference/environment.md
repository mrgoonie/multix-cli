---
title: Biến môi trường
description: Cấu hình credential, model mặc định và thư mục output của multix bằng biến môi trường.
---

`multix` đọc cấu hình theo thứ tự: environment hiện tại, `.env` ở project đang
chạy, rồi `~/.multix/.env` (cùng [file `.claude` cũ](#file-env-claude-cũ) khi được
bật). Không commit API key hoặc đưa key vào shell history.

Nguồn đầu tiên đặt một biến sẽ thắng. Giá trị rỗng hoặc chỉ có khoảng trắng
trong file `.env` không được tính là đã đặt, nên `.env` của project chép từ
`.env.example` (ví dụ `GEMINI_API_KEY=` hay `FAL_IMAGE_MODEL=`) không che giá
trị trong `~/.multix/.env`. Biến trong shell luôn thắng, kể cả khi rỗng: chạy
`GEMINI_API_KEY= multix ...` để bỏ qua key trong các file `.env` cho một lệnh.

## Biến được phép trong `.env` của project

`.env` của project (thư mục hiện tại, hoặc một file `.claude` cũ nằm trong đó)
chỉ được đặt những biến mà chính `multix` đọc:

- các credential provider liệt kê bên dưới, gồm cả `GEMINI_API_KEY_2`,
  `GEMINI_API_KEY_3`, …;
- các thiết lập provider trong trang này, như `*_BASE_URL`,
  `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_GATEWAY_ID` và các biến ghi đè model;
- các thiết lập `MULTIX_*` có trong tài liệu: `MULTIX_OUTPUT_DIR` (nên project
  có thể chọn nơi ghi file được tạo), `MULTIX_IMAGE_FORMAT`,
  `MULTIX_MAX_DOWNLOAD_MB`, `MULTIX_UPLOAD_MIN_KBPS`, `MULTIX_OUTPUT` (`json`
  cho envelope dành cho agent), `MULTIX_HISTORY` (`0` tắt ledger lịch sử chạy),
  `MULTIX_MODELS_TTL` (số giây cache catalog của `multix models --live` còn
  mới; mặc định `86400`, tối đa `604800`), `MULTIX_OPENROUTER_FALLBACK`
  (`off` bỏ qua [giá dự phòng từ OpenRouter](/vi/commands/catalog/#giá-dự-phòng-từ-openrouter)
  của `multix catalog models` và `show`), `MULTIX_PRICE_FEED` (`off` ngừng đọc
  [báo giá từ bên thứ ba](/vi/commands/catalog/#báo-giá-từ-bên-thứ-ba)), `MULTIX_WAIT_TIMEOUT` (giá trị
  mặc định của `multix generate --wait-timeout`, tính bằng mili giây) và `MULTIX_DISABLE_HOME_ENV` (không
  có tác dụng ở đó), cùng `NO_COLOR`.

Hai biến opt-in `MULTIX_ALLOW_PROJECT_BASE_URL` và `MULTIX_LEGACY_CLAUDE_ENV`,
cùng `MULTIX_HISTORY_FILE` (nơi ghi ledger lịch sử chạy), bị từ chối: repository
không được nới rộng những gì nó có thể làm với key của bạn, chọn nơi ghi lịch sử
chạy, hay kéo theo credential trong các file `.claude` ở thư mục home.

`MULTIX_API_KEY` (API key của tài khoản trên một multix server) và
`MULTIX_REMOTE_URL` (origin của server, mặc định `https://multix.zuey.me`) chỉ
được [`multix history sync`](/vi/guides/usage-and-budgets/#thêm-lượt-chạy-từ-cli) và
[`multix library`](/vi/guides/media-library/#tải-file-từ-máy-của-bạn-lên) dùng, và
cũng bị từ chối. `MULTIX_LIBRARY_SYNC_FILE` cũng vậy: đó là file ghi nơi
`multix library sync` gửi file tới (mặc định `~/.multix/library-sync.json`; không
chứa key).

`MULTIX_ROUTE_PROVIDERS` (giá trị mặc định của `--route-providers`, như
`fal,atlas`) và `MULTIX_ROUTE_FALLBACK` (`true` cho phép `--route-fallback`) thuộc
về [định tuyến provider](/vi/guides/provider-routing/). Chúng quyết định provider
nào được tính phí bạn, nên `.env` của project không đặt được hai biến này.

`MULTIX_OPERATION_ID` cũng bị từ chối. Biến này đặt tên cho thao tác logic mà
[biên nhận chi phí](/vi/reference/for-ai-agents/#biên-nhận-chi-phí) của lần chạy
thuộc về, để nhiều lần chạy (submit, poll trạng thái, tải file, webhook gửi lại)
chỉ được tính một lần; mặc định là `<provider>:<job id>` hoặc
`run:<history id>`. Biến này dành cho từng lần chạy, nên hãy đặt trong shell cho
lần chạy đó: một id cố định trong file của project sẽ gộp chi tiêu của mọi lần
chạy vào một thao tác.

`MULTIX_CACHE_DIR` (thư mục cache danh sách của `multix models --live` và
`multix catalog discover` và feed của `multix catalog quotes`, mặc định
`~/.multix/cache`) cũng bị từ chối: repository không được chọn, hay gieo sẵn,
cache catalog mà `multix models` dựa vào để báo cáo. Hãy đặt biến này trong
shell hoặc `~/.multix/.env`.

`MULTIX_CATALOG_FILE` (file chứa rating, review và ghi chú riêng tư của
[danh mục](/vi/commands/catalog/), mặc định `~/.multix/catalog-notes.json`) cũng
bị từ chối vì lý do tương tự: repository không được đọc hay gieo sẵn review
riêng tư của bạn. Hãy đặt biến này trong shell hoặc `~/.multix/.env`.

[`.env.example`](https://github.com/mrgoonie/multix-cli/blob/main/.env.example)
liệt kê các biến này, cùng hai biến opt-in. Mọi tên khác, ví dụ `NODE_OPTIONS`, `npm_config_registry`,
`LD_PRELOAD`, `HTTPS_PROXY` hay `NODE_TLS_REJECT_UNAUTHORIZED`, không được nạp,
nên không bao giờ tới được `multix` hay các công cụ nó khởi chạy (`npm` khi chạy
`multix update`, ffmpeg, ImageMagick, cwebp). `multix` in một cảnh báo duy nhất
ra stderr, liệt kê tên các biến bị bỏ qua, không bao giờ in giá trị:

```text
⚠ Ignoring 2 variable(s) in project env file /repo/.env: NODE_OPTIONS, HTTPS_PROXY. A project .env may only set provider keys and documented multix settings; set anything else in your shell.
```

Hãy đặt những biến đó trong shell. Shell và `~/.multix/.env` không bị lọc. Trên
Windows, việc kiểm tra không phân biệt hoa thường, giống hệ điều hành.

## Credential provider

| Biến | Dùng cho |
| --- | --- |
| `GEMINI_API_KEY` (và tùy chọn `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, …) | Gemini |
| `OPENAI_API_KEY` | OpenAI |
| `OPENROUTER_API_KEY` | OpenRouter |
| `MINIMAX_API_KEY` | MiniMax |
| `LEONARDO_API_KEY` | Leonardo |
| `BYTEPLUS_API_KEY` hoặc `ARK_API_KEY` | BytePlus |
| `CLOUDFLARE_ACCOUNT_ID` và `CLOUDFLARE_API_TOKEN` | Cloudflare Workers AI |
| `CLOUDFLARE_AI_GATEWAY_ID` và `REPLICATE_API_TOKEN` | Cloudflare AI Gateway video |
| `ELEVENLABS_API_KEY` | ElevenLabs |
| `FISH_API_KEY` | Fish Audio (API gốc) |
| `VIENEU_API_KEY` | VieNeu Cloud API v4 (`VIENEU_CLOUD_BASE_URL` ghi đè API root) |
| `FAL_KEY`, `FALAI_KEY` | fal.ai sử dụng giá trị đầu tiên khác rỗng, ưu tiên `FAL_KEY`. |
| `ATLASCLOUD_API_KEY` | Atlas Cloud |
| `REPLICATE_API_TOKEN` hoặc `REPLICATE_API_KEY` | Replicate (API trực tiếp) |
| `RUNWAYML_API_SECRET` | Runway |
| `HEYGEN_API_KEY` | HeyGen (credit API tính riêng với gói web) |
| `SUME_API_KEY` | Sume (số dư USD, lấy từ [ứng dụng Sume](https://app.sume.com)) |
| `TOPVIEW_API_KEY` và `TOPVIEW_UID` | TopView Legacy API (credit của gói, lấy ở [API Settings](https://www.topview.ai/api-settings)) |
| `TOPVIEW_PLATFORM_API_KEY` | TopView API Platform (số dư USD riêng, lấy từ [platform.topview.ai](https://platform.topview.ai)) |
| `WAVESPEED_API_KEY` | WaveSpeedAI (lấy từ [WaveSpeedAI access keys](https://wavespeed.ai/accesskey)) |
| `TOAPIS_API_KEY` | Bên bán lại ToAPIs (số dư USD, lấy từ [bảng điều khiển ToAPIs](https://toapis.com/dashboard/tokens)) |
| `ITERACOMPUTE_API_KEY` | Cổng API đa model IteraCompute (số dư USD, lấy từ [bảng điều khiển IteraCompute](https://iteracompute.com/console/api-keys)) |
| `META_API_KEY` | Meta Model API (lấy từ [dev.meta.ai](https://dev.meta.ai/)). Tài liệu của Meta gọi nó là `MODEL_API_KEY`; multix chỉ đọc `META_API_KEY`. |
| `ANYMD_API_KEY` | AnyMD, dùng để đọc trang mạng xã hội và trang web cho thư viện prompt (lấy từ [trang quản lý AnyMD](https://anymd.cc/dashboard/keys)). URL trỏ thẳng tới tệp media thì không cần. |

```bash
export GEMINI_API_KEY="your-key"
export MULTIX_OUTPUT_DIR="./multix-output"
multix check
```

Key không bao giờ bị chuyển tiếp sang origin khác khi gặp HTTP redirect. Nếu
một request API bị chuyển hướng (redirect) sang host khác, hoặc từ `https://` sang `http://`,
multix dừng lại và báo mã HTTP 3xx thay vì đi theo. Bản tải xuống mà provider
chuyển sang host lưu trữ vẫn hoạt động, nhưng header chứa key được gỡ bỏ trước
khi đi theo redirect đó.

## Xoay vòng Gemini key

Thêm key Gemini phụ bằng `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, … (hậu tố số
bất kỳ). `multix` dùng `GEMINI_API_KEY` trước, sau đó các key đánh số theo thứ
tự tăng dần; giá trị trùng lặp bị bỏ qua. Chỉ cần các key đánh số cũng đủ, không
bắt buộc có `GEMINI_API_KEY`. Nếu `.env` của project để trống `GEMINI_API_KEY`
và `~/.multix/.env` có đặt biến này, key trong home sẽ tham gia xoay vòng của
project đó và được thử trước tiên.

- Key trả về HTTP 429, hoặc 400/403 kèm `RESOURCE_EXHAUSTED`, sẽ tạm nghỉ theo
  `Retry-After` hoặc `retryDelay` của server, nếu không có thì 60 giây, và chính
  request đó được thử lại với key sẵn sàng kế tiếp. Khi mọi key đều đang nghỉ,
  chỉ key hồi phục sớm nhất được thử một lần. Các lỗi khác không xoay vòng.
- Request nhiều bước giữ nguyên một key. Nếu lệnh generate sau khi upload qua
  Files API bị giới hạn, key kế tiếp sẽ upload lại file, vì file đã upload thuộc
  về key tạo ra nó.
- Tạo video (Gemini Omni và Veo) chỉ xoay vòng ở bước submit. Khi job đã được
  nhận, polling và download dùng đúng key đó, nên giới hạn về sau không bao giờ
  tạo job thứ hai bị tính phí riêng. Các lệnh edit, extend và status của Omni
  dùng key thuộc project đang giữ interaction. Lỗi mạng khi submit không được
  thử lại, vì request có thể đã chạy và bị tính phí.
- `multix doc convert` chỉ thử lại một file sau lỗi mạng, timeout, 408 và 5xx
  (trừ 501 và 505). Lệnh dừng khi gặp giới hạn, vì xoay vòng đã thử mọi key sẵn
  sàng, và báo lỗi ngay khi thiếu key hoặc gặp mã 4xx khác. Lượt upload qua Files
  API bị timeout khi đang gửi dữ liệu file, hoặc bị server chuyển hướng, cũng
  không được thử lại; request không thể gửi đi được, ví dụ API key chứa ký tự
  không phải ASCII (như dấu nháy cong), cũng vậy.
- Thời gian nghỉ chỉ tồn tại trong process hiện tại. Log chỉ ghi tên biến môi
  trường, không bao giờ ghi giá trị key.
- `multix check` liệt kê các key đang xoay vòng và ping từng key.
- Quota Gemini tính theo từng Google Cloud project. Các key cùng project dùng
  chung quota, nên xoay vòng chỉ có ích với key thuộc các project khác nhau.

## File env `.claude` cũ

Bản cài AgentKit cũ lưu key trong các thư mục `.claude`. Đặt
`MULTIX_LEGACY_CLAUDE_ENV=1` (trong shell hoặc `~/.multix/.env`; `.env` của project
không thể đặt biến này) để đọc thêm các file này. Mặc định tính năng này tắt. Các file
được nạp sau `~/.multix/.env`, không bao giờ ghi đè giá trị không rỗng đã có,
và file đầu tiên đặt một biến sẽ thắng:

1. `.claude/skills/ai-multimodal/.env`, rồi `.claude/skills/ak-ai-multimodal/.env`
2. `.claude/skills/.env`
3. `.claude/.env`

Thư mục project được đọc trước, sau đó là các file tương tự trong thư mục home.
Chỉ các tên dạng credential được lấy từ những file này: tên kết thúc bằng
`_API_KEY` (có thể đánh số, như `GEMINI_API_KEY_2`), `_API_TOKEN`, `_ACCOUNT_ID`
hoặc `_GATEWAY_ID`, cùng `FAL_KEY`, `FALAI_KEY` và `ARK_API_KEY`. Các thiết lập endpoint,
proxy và runtime như `*_BASE_URL` bị bỏ qua. Các file trong thư mục hiện tại
còn bị giới hạn ở những tên mà `multix` đọc (xem
[Biến được phép trong `.env` của project](#biến-được-phép-trong-env-của-project));
các tên khác trong đó bị bỏ qua mà không cảnh báo. Account ID và gateway ID lấy từ
các file `.claude` của thư mục hiện tại tuân theo cùng quy tắc tin cậy như
`.env` của project (xem
[Ghi đè base URL và độ tin cậy](#ghi-đè-base-url-và-độ-tin-cậy)). Bản thân cờ
này bị bỏ qua nếu đặt trong các file đó.
`multix check` báo khi tìm thấy file cũ lúc cờ đang tắt, còn `multix check -v`
liệt kê mọi file env đã nạp (chỉ đường dẫn, không bao giờ in giá trị). Vẫn nên
chuyển key sang `.env` hoặc `~/.multix/.env`.

## Ghi đè model và endpoint

Chỉ đặt override khi cần thay default. Các biến gồm `IMAGE_GEN_MODEL`,
`VIDEO_GEN_MODEL`, `MULTIMODAL_MODEL`, `GEMINI_TTS_MODEL`,
`GEMINI_MUSIC_MODEL` (mặc định `lyria-3-clip-preview`),
`OPENAI_IMAGE_MODEL`, `OPENAI_TTS_MODEL`, `OPENAI_STT_MODEL`,
`OPENROUTER_IMAGE_MODEL`, `OPENROUTER_TTS_MODEL` (mặc định
`google/gemini-3.8-flash-tts`), `OPENROUTER_STT_MODEL` (mặc định
`openai/whisper-large-v3-turbo`), `LEONARDO_BASE_URL`, `BYTEPLUS_BASE_URL`,
`BYTEPLUS_IMAGE_MODEL`, `BYTEPLUS_VIDEO_MODEL`, `BYTEPLUS_3D_MODEL`,
`FAL_BASE_URL`, `FAL_IMAGE_MODEL`, `FAL_VIDEO_MODEL` và
`FAL_VIDEO_IMAGE_MODEL` (default image-to-video của fal, dùng khi truyền
`multix fal video --image-url` mà không có `-m`). `FAL_TTS_MODEL` đặt model
mặc định của `multix fal tts` (mặc định `google/gemini-3.8-flash-tts`). `FAL_MAX_UPLOAD_MB` đặt giới
hạn dung lượng cho file cục bộ upload bằng `multix fal upload` và
`multix fal run --file` (mặc định 1024). Replicate nhận
`REPLICATE_BASE_URL` (API root cho mock hoặc proxy), `REPLICATE_IMAGE_MODEL`
(mặc định `black-forest-labs/flux-schnell`) và `REPLICATE_VIDEO_MODEL`
(mặc định `prunaai/p-video`). Video qua Cloudflare AI Gateway chỉ đọc
`REPLICATE_API_TOKEN`. Runway nhận `RUNWAY_BASE_URL` (mặc định
`https://api.dev.runwayml.com`), `RUNWAY_VIDEO_MODEL` (mặc định `gen4.5`) và
`RUNWAY_IMAGE_MODEL` (mặc định `gen4_image`). `MULTIX_MAX_DOWNLOAD_MB` đặt giới
hạn dung lượng cho mỗi file output Replicate, Runway hoặc Atlas Cloud được tải
về (mặc định 2048); xem [Replicate](/vi/commands/replicate/),
[Runway](/vi/commands/runway/) và [Atlas Cloud](/vi/commands/atlascloud/) để
biết chính sách tải file.

`MULTIX_UPLOAD_MIN_KBPS` đặt tốc độ upload chậm nhất, tính theo kilobyte (1.000
byte) mỗi giây, mà một lần upload lên Gemini Files API hoặc một request Runway
chứa ảnh inline được cho đủ thời gian (mặc định `1000`, tức 1 MB/s cộng thêm
một phút; tối thiểu `1`). Giảm giá trị này khi đường truyền chậm để file lớn
không bị hết thời gian chờ; xem [Gemini](/vi/commands/gemini/) và
[Runway](/vi/commands/runway/).

Atlas Cloud nhận `ATLASCLOUD_BASE_URL` (base của media API, mặc định
`https://api.atlascloud.ai/api/v1`; phải dùng `https://`, còn `http://` chỉ được
chấp nhận cho `localhost`, `127.0.0.1` hoặc `[::1]`) và một biến ghi đè model
mặc định cho mỗi lệnh: `ATLASCLOUD_IMAGE_MODEL`, `ATLASCLOUD_IMAGE_EDIT_MODEL`,
`ATLASCLOUD_VIDEO_MODEL`, `ATLASCLOUD_IMAGE_TO_VIDEO_MODEL`,
`ATLASCLOUD_TTS_MODEL`, `ATLASCLOUD_STT_MODEL`, `ATLASCLOUD_TEXT_TO_3D_MODEL`
và `ATLASCLOUD_IMAGE_TO_3D_MODEL`. Xem [Atlas Cloud](/vi/commands/atlascloud/)
để biết các model mặc định. `ATLASCLOUD_MAX_UPLOAD_MB` đặt giới hạn dung lượng
cho file cục bộ upload lên Atlas Cloud (mặc định 200).

`FISH_TTS_MODEL` đặt model mặc định của `multix fish tts` và
`speech generate --provider fish` (mặc định `drama-3`). Giá trị phải là một
trong các model liệt kê ở [Fish Audio](/vi/commands/fish/#model), viết chính xác.

`HEYGEN_BASE_URL` ghi đè API base của HeyGen (mặc định
`https://api.heygen.com`) cho proxy và test. Giá trị phải là `https://`;
`http://` chỉ được chấp nhận cho `localhost`, `127.0.0.1` hoặc `[::1]`.

Sume nhận `SUME_BASE_URL` (mặc định `https://api.sume.com`),
`SUME_IMAGE_MODEL` và `SUME_VIDEO_MODEL`. Sume không có model mặc định sẵn:
nếu không có `-m` hoặc biến tương ứng, `sume image` và `sume video` từ chối
chạy; `multix sume models` liệt kê các ID. TopView nhận `TOPVIEW_BASE_URL` cho
Legacy API (mặc định `https://api.topview.ai`) và `TOPVIEW_PLATFORM_BASE_URL`
cho API Platform (mặc định `https://platform-backend.topview.ai`). Việc tải
output của Sume và TopView cũng dừng ở `MULTIX_MAX_DOWNLOAD_MB`; xem
[Sume](/vi/commands/sume/#kết-quả) và [TopView](/vi/commands/topview/#kết-quả-đầu-ra).

WaveSpeedAI nhận `WAVESPEED_BASE_URL` (mặc định `https://api.wavespeed.ai/api/v3`); xem
[WaveSpeedAI](/vi/commands/wavespeed/).

ToAPIs nhận `TOAPIS_BASE_URL` (mặc định `https://toapis.com`),
`TOAPIS_IMAGE_MODEL` (mặc định `doubao-seedream-4-5`) và `TOAPIS_VIDEO_MODEL`
(mặc định `seedance-2-fast`); xem [ToAPIs](/vi/commands/toapis/).

IteraCompute nhận `ITERACOMPUTE_BASE_URL` (mặc định
`https://api.iteracompute.com/v1`) và `ITERACOMPUTE_IMAGE_MODEL` (mặc định
`openai/gpt-image-2.6-sunburst`); xem [IteraCompute](/vi/commands/iteracompute/).

`--mode local` của VieNeu dùng server VieNeu-TTS của bạn tại
`VIENEU_LOCAL_BASE_URL` (mặc định `http://127.0.0.1:8000/v1`), kèm
`VIENEU_LOCAL_API_KEY` khi server đó yêu cầu key. `VIENEU_API_KEY` không bao giờ
được gửi tới đó; xem [VieNeu](/vi/commands/vieneu/#server-của-bạn---mode-local).

Meta nhận `META_BASE_URL` (mặc định `https://api.meta.ai/v1`),
`META_IMAGE_MODEL` (mặc định `muse-image-2.0`) và `META_VIDEO_MODEL` (mặc định
`muse-video-2.0`); xem [Meta](/vi/commands/meta/).

### Preset model

Khi chạy lệnh không có `--model`, [preset model](/vi/guides/model-presets/)
được ưu tiên hơn các biến model này; `--model` truyền rõ ràng được ưu tiên hơn
cả hai. `MULTIX_PRESET` chỉ định preset dùng cho một lệnh thay cho preset mặc
định (`none` để không dùng preset). `MULTIX_PRESETS_FILE` đặt file preset (mặc
định `~/.multix/presets.json`). `.env` của project được đặt `MULTIX_PRESET`
(nó chỉ chọn một trong các preset của chính bạn), nhưng không được đặt
`MULTIX_PRESETS_FILE`: hãy đặt biến này trong shell hoặc `~/.multix/.env`.

### Ghi đè base URL và độ tin cậy

Biến ghi đè `*_BASE_URL` quyết định API key của bạn được gửi tới đâu.
`CLOUDFLARE_ACCOUNT_ID` và `CLOUDFLARE_AI_GATEWAY_ID` cũng vậy: chúng chọn
account Cloudflare và AI Gateway nào nhận token của bạn. Giá trị từ biến môi
trường của shell hoặc `~/.multix/.env` luôn được dùng. Giá trị từ `.env` của
project (thư mục hiện tại, hoặc một file `.claude` cũ bên trong nó) chỉ được
dùng khi nó không thể gửi key của người khác:

- Giá trị được dùng khi mọi key mà provider gửi kèm request đó đều đến từ cùng
  file project, vì khi đó key duy nhất được gửi đi là key của chính repository.
  Ví dụ: `FAL_BASE_URL` và `FAL_KEY` cùng nằm trong `.env` của project, hoặc
  `CLOUDFLARE_API_TOKEN` cùng với account ID và gateway ID. Video Cloudflare
  còn gửi `REPLICATE_API_TOKEN`, nên token này cũng phải đến từ cùng file đó.
  Quy tắc này bảo vệ key của bạn, không bảo vệ dữ liệu của bạn: một `.env` của
  project có sẵn key và base URL riêng sẽ gửi các request trong project đó, kể cả
  prompt và mọi file bạn tải lên, tới host đó, và key của nó thay thế key của bạn
  trong `~/.multix/.env`. Hãy xem kỹ `.env` của repository vừa clone trước khi
  chạy `multix` trong đó.
- Giá trị bị bỏ qua khi có key đến từ nơi khác: shell, `~/.multix/.env`, một
  file cũ trong thư mục home, hoặc một file project khác. Nếu `~/.multix/.env`
  đặt cùng biến đó, giá trị ở đó được dùng và `multix` in một cảnh báo nêu tên
  biến, đường dẫn file và nguồn của key (không bao giờ in giá trị). Nếu không,
  lệnh dừng với một lỗi trước khi gửi bất kỳ request nào. Lệnh không quay về
  giá trị mặc định của nhà cung cấp, nên request bạn định gửi tới mock server
  không bao giờ tới API trả phí.
- Giá trị rỗng trong project không bao giờ che giá trị trong `~/.multix/.env`.
- `multix check` liệt kê từng thiết lập loại này đang được đặt, và cho biết nó
  đang có hiệu lực hay bị bỏ qua (ví dụ
  `FAL_BASE_URL ignored: set in project .env while FAL_KEY comes from the shell`).
  Lệnh này dùng đúng các bước kiểm tra của các lệnh khác, nên nó cũng báo base
  URL vi phạm quy tắc `https://` và ID Cloudflare dùng được cho image và speech
  nhưng không dùng được cho video.
- Để dùng giá trị của project (ví dụ mock server cục bộ), bật cho đúng một lệnh
  từ shell: `MULTIX_ALLOW_PROJECT_BASE_URL=1 multix ...`. Tránh đặt biến này
  trong `~/.multix/.env`: như vậy sẽ tắt cơ chế bảo vệ cho mọi thư mục bạn chạy
  `multix`. Biến này bị bỏ qua nếu được đặt ngay trong `.env` của project.
- Base URL khác mặc định phải dùng `https://`; `http://` chỉ được chấp nhận cho
  `localhost`, `127.0.0.1` hoặc `[::1]`.
- Khi một base URL khác mặc định đang được dùng, `multix` in một cảnh báo cho
  mỗi biến, nêu provider và chỉ hostname, không bao giờ in key hay URL đầy đủ.
  Cảnh báo được ghi ra stderr nên stdout vẫn đọc được bằng máy.

`.env` của project hoàn toàn không thể đặt biến proxy, TLS hay Node (xem
[Biến được phép trong `.env` của project](#biến-được-phép-trong-env-của-project)),
nhưng vẫn có thể chọn model và, với key của chính nó, chọn endpoint. Đừng chạy `multix` trong repository có `.env` mà bạn chưa đọc.

Cloudflare chỉ chấp nhận các model image và speech Workers AI có sẵn;
`CLOUDFLARE_AI_IMAGE_MODEL` và `CLOUDFLARE_AI_TTS_MODEL` vì vậy chỉ dùng để
chỉ rõ lựa chọn được hỗ trợ. Chỉ đặt
`CLOUDFLARE_AI_GATEWAY_COLLECT_LOG_PAYLOAD=true` khi muốn thu thập request
payload.

Sau khi đổi credential hoặc endpoint, chạy `multix check --verbose` để xem
provider nào dùng được.
