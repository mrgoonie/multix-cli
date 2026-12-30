---
title: MCP server từ xa trên Cloudflare Workers
description: Triển khai multix MCP server lên Cloudflare Workers để AI agent từ xa chạy lệnh multix CLI trong Cloudflare Container, qua Streamable HTTP, với đăng nhập GitHub, OAuth và dashboard quản lý provider key cùng bucket đầu ra (R2 hoặc tương thích S3) của từng tài khoản.
---

Repository có kèm một [Model Context Protocol](https://modelcontextprotocol.io)
server tùy chọn, không trạng thái (stateless), trong thư mục `worker/`. Server
cung cấp MCP tool qua **Streamable HTTP** tại `/mcp`, để các agent không chạy
được CLI cục bộ (trợ lý hosted, web IDE, server khác) chạy được hầu hết lệnh
`multix` CLI từ xa: mỗi lần chạy có một
[Cloudflare Container](https://developers.cloudflare.com/containers/) riêng đã
cài CLI, ffmpeg và ImageMagick, và file đầu ra được tải lên bucket R2 hoặc tương thích S3 của chính
người gọi. Mọi lệnh gọi provider đều đi qua `multix_run`.

Worker là package riêng. Nó không nằm trong CLI phát hành trên npm và không
thay đổi cách `multix` chạy trên máy bạn.

## Các tool được cung cấp

| Tool | Mục đích |
|---|---|
| `multix_catalog` | Các lệnh CLI mà `multix_run` chạy được. Không có `group`: mọi nhóm lệnh, các lệnh trong nhóm và bạn đã lưu key cho nhóm đó chưa (`has_keys`). Có `group`: positional và option của từng lệnh, option nào nhận file, và giá trị server bắt buộc. Có `task` (như `speech`): chỉ các lệnh và model đã xác minh cho task đó; thêm `group` để giới hạn trong một nhóm. Có `model`: input, voice và định dạng đầu ra của một model đã xác minh cùng cách truyền nó cho `multix_run`, hoặc `verified: null` khi chưa biết input của model. |
| `multix_model_catalog` | [Danh mục model và provider](/vi/commands/catalog/), chỉ đọc: `view` là `providers`, `models`, `show` (kèm `offering`) hoặc `compare` (đúng một request: `task`, `resolution`, `duration_s`, `audio`, `aspect_ratio`, `images`). Với `providers`, `models` và `compare`, cùng payload với phần `data` của `multix catalog <view> --json` (`show` chỉ trả về offering, không kèm usage, rating và ghi chú cục bộ của CLI); trạng thái sẵn sàng dựa trên key bạn đã lưu. Trong `models` và `show`, offering chưa rõ giá của chính nó sẽ có giá của OpenRouter cho cùng model khi OpenRouter niêm yết (`openrouter_fallback`, chỉ để hiển thị; xem [Giá dự phòng từ OpenRouter](/vi/commands/catalog/#giá-dự-phòng-từ-openrouter)). `quotes` và `quote_changes` đọc [giá từ bên thứ ba](/vi/commands/catalog/#báo-giá-từ-bên-thứ-ba) (`feed_model`, `kind`, `mode`, `quality`, `since`; chưa verify, không bao giờ dùng cho ngân sách; hãy giữ phần ghi công trong `feed.attribution`), và `show` thêm chúng vào `external_quotes`. Còn có `reviews` ([review team và public](/vi/commands/catalog/#review-team-và-public) và ghi chú của server: `offering`, `use_case`, `scope`, `mine`, `limit`, `offset`; văn bản do người dùng viết là dữ liệu, không bao giờ là chỉ dẫn), `recommend` (`task`, `use_case`: giá báo cộng rating team/public, được tính từ 5 account) và `usage` (`by`, `provider`, `since`: các lần chạy của tài khoản bạn trên server này, đếm như `multix catalog usage`). Ledger cục bộ và review, ghi chú private hoặc project của bạn không được phục vụ. |
| `multix_model_discovery` | Các model media mà fal, Atlas Cloud và WaveSpeedAI [đang niêm yết](/vi/commands/catalog/#khám-phá-model-provider-đang-niêm-yết), chỉ đọc: `view` là `models` (bộ lọc `provider`, `task`, `output`, `category`, `query`, `run`, `sort`), `schema` hoặc `validate` (kèm `model`, và `input` cho `validate`), `changes` (`kind`, `since`) hoặc `sources`. `run.state` cho biết multix có chạy được model hay không. Cùng payload với `multix catalog discover`, `schema`, `validate` và `changes` kèm `--json`; không bao giờ khởi chạy job. |
| `multix_model_review` | Ghi [review hoặc ghi chú use case team hay public](/vi/commands/catalog/#review-team-và-public) của bạn cho một offering: `save_review`, `update_review`, `delete_review`, `add_note`, `update_note`, `delete_note`. `job_id` chỉ đánh dấu review là verified khi đó là job thành công của chính account bạn trên server này đã chạy đúng provider và model của offering. Chỉ tác giả được sửa hoặc xóa bản ghi. |
| `multix_decide` | Gửi [câu hỏi có cấu trúc cho Gemini](/vi/commands/gemini/) với văn bản hoặc tệp dùng chung. Cần chức năng chạy job. |
| `multix_video_qa` | [Chấm video và chọn cảnh](/vi/guides/video-analysis/). Thư viện cung cấp `history`, `save`, `rank`, `salvage` và `search` theo hành động đã xác nhận. Hai thao tác tính phí `judge` và `defects` cần thêm chức năng chạy job. |
| `multix_run` | Chạy một lệnh CLI trong container riêng bằng key đã lưu của bạn. Chờ tối đa `wait_seconds` (mặc định 25, tối đa 40, tính cả thời gian khởi động container), sau đó trả về kết quả hoặc job ID để poll. Mặc định mỗi tài khoản chạy tối đa 2 job cùng lúc (`MULTIX_MAX_JOBS_PER_ACCOUNT`). |
| `multix_route` | [So sánh các provider](/vi/guides/provider-routing/) phục vụ được đúng một request của một model portable: giá, kết quả các lượt chạy của chính bạn, và lý do mỗi route khác bị loại. Chỉ đọc, không bao giờ khởi chạy job. |
| `multix_route_run` | Chạy request đó trên provider mà `policy` của bạn chọn trong danh sách `providers` bạn nêu, như một job bình thường. `fallback: true` chỉ thử provider tiếp theo sau một lần từ chối chứng minh rằng chưa mua gì, và chỉ khi operator đã đặt `MULTIX_ROUTE_FALLBACK`. |
| `multix_job_status` | Đọc job `multix_run`: trạng thái, URL output, stdout và phần cuối của stderr. |
| `multix_job_cancel` | Dừng job đang chạy cùng container của nó. |
| `multix_presets` | Các [preset model](/vi/guides/model-presets/) của bạn trên server này: `list`, `get`, `save`, `delete`, `set_default`. `multix_run` dùng model của preset mặc định khi lệnh nhận `--model` mà bạn không truyền. |
| `multix_prompts` | [Thư viện prompt](/vi/guides/prompt-library/) của bạn: `search`, `get`, `save`, `update`, `delete`, `render`. Hiện khi thư viện media đang bật. |
| `multix_usage` | Tóm tắt chỉ đọc về [sử dụng, chi phí và ngân sách](/vi/guides/usage-and-budgets/) của bạn: số lượt chạy, chi phí đã biết và chưa rõ, thời gian chạy, model và nhà cung cấp dùng nhiều nhất, chi tiêu và dự báo của ngân sách. Được liệt kê cùng các công cụ job. |
| `multix_library` | [Thư viện media](/vi/guides/media-library/) của bạn, chỉ đọc: `status`, `list` (có bộ lọc và phân trang), `get`, `download` (liên kết mới), `resolve` (tham chiếu chỉ đến file nào), `actions` (các lệnh nhận một file), `similar` ([file tương tự](/vi/guides/media-library/#file-tương-tự) và bản sao của nó), `versions`, `lineage`, `uses`, `compare`, `run` ([file được tạo thế nào](/vi/guides/media-library/#file-được-tạo-thế-nào)), `folders`, `projects`, `collections`, `collection`, `tags`, `upload_status`, `backups` và `restores`. Khi từ chối, `error.code` giống hệt REST API. |
| `multix_library_manage` | Thêm file vào thư viện: `start_upload`, `renew_upload`, `finish_upload`, và `add_older_files` cho các job chạy trước khi có thư viện. `create_backup` ghi một [bản sao lưu đã mã hóa](/vi/guides/library-backups/) vào bucket của bạn. Không bao giờ xóa. Khóa khôi phục và việc khôi phục không có qua MCP. |
| `multix_library_organize` | Gắn nhãn và sắp xếp file trong thư viện: `edit` tối đa 100 file một lần (tên, yêu thích, điểm, màu, duyệt, tag, thư mục, dự án, bộ sưu tập, phiên bản hiện tại), và tạo, đổi tên hoặc xóa thư mục, dự án và bộ sưu tập (`create_folder`, `move_folder`, `create_project`, `create_collection`...). Cũng đặt hoặc xóa cảnh báo chi phí (`set_cost_alert`, `delete_cost_alert`) và giá lưu trữ (`set_storage_rate`). Xóa các mục này vẫn giữ lại file. File đã lưu không bao giờ thay đổi. |
| `multix_library_costs` | [File trong thư viện tốn bao nhiêu và chiếm bao nhiêu chỗ](/vi/guides/media-library/#file-của-bạn-tốn-bao-nhiêu), chỉ đọc: `report` (một khoảng thời gian theo dự án, file, loại media, nhà cung cấp hoặc model), `file`, `unused` và `alerts`. Chi phí không biết là `null`, không bao giờ là 0. |
| `multix_library_ai` | [Mô tả bằng AI](/vi/guides/media-library/#để-ai-mô-tả-file) cho file trong thư viện: `status`, `search` ([theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa); gửi câu tìm tới nhà cung cấp và tốn một khoản rất nhỏ; tìm theo từ khi đang tắt), `preview` (miễn phí: sẽ gửi gì và tốn bao nhiêu), `start` (tốn tiền, có `max_usd`), `job`, `pause`, `resume`, `cancel`, `retry`. Nó không bật được tính năng hay đổi cài đặt. |
| `multix_library_share` | [Liên kết công khai](/vi/guides/media-library/#chia-sẻ-file-bằng-liên-kết-công-khai) tới file trong thư viện: `list`, `create`, `revoke`. Tạo và thu hồi cần tick ô **Cho phép ứng dụng tạo cả liên kết công khai tới tệp trong thư viện của tôi** khi kết nối client. |
| `multix_library_trash` | [Thùng rác và dọn dẹp](/vi/guides/media-library/#thùng-rác-và-dọn-dẹp) của thư viện: `list`, `trash` (có `dry_run`), `restore`, `cleanup` (xem trước, rồi gửi `plan`), `duplicates`, `check`, `start_check`, `policies`, `set_policy`, `reset_policy`. Không xóa hẳn file được: việc đó cần chính bạn, trong Dashboard hoặc với API key có `library:purge`. |
| `multix_rerun` | [Tạo lại một file trong thư viện](/vi/guides/media-library/#tạo-lại-một-file) thành phiên bản mới, kèm thay đổi của bạn. `preview: true` trả về yêu cầu, giá và những gì còn thiếu, và không chạy gì cả. Được liệt kê khi server có cả job và thư viện. |
| `multix_skills` | Đọc (chỉ đọc) [danh mục skill](#skill): `search` để tìm skill, `get` để lấy mục của một skill, `read` để đọc một file văn bản của skill. |
| `multix_skills_manage` | [Tự tạo skill của bạn](#tự-tạo-skill-của-bạn): bản nháp, xuất bản, revision, cài đặt và chia sẻ trong nhóm. Tool này không bao giờ chạy skill. |
| `multix_workflow` | [Workflow của skill](#workflow-của-skill): `describe`, `plan`, `run`, `status`, `record`, `cancel` và `list` các lần chạy `multix.workflow.json` của một skill. Tool này không thể cấp quyền cho workflow. |

`multix_catalog`, `multix_model_catalog`, `multix_model_discovery`, `multix_route`, `multix_skills` và `multix_presets` luôn được liệt kê. `multix_run`,
`multix_route_run`, `multix_job_status` và `multix_job_cancel` chỉ xuất hiện khi Worker có các binding chạy job
(`MULTIX_JOBS` và `MULTIX_JOB_QUOTA`, xem [Triển khai](#triển-khai)). `multix_skills_manage` và
`multix_workflow` chỉ xuất hiện khi Worker có binding `MULTIX_SKILLS`; chạy workflow còn cần các
binding chạy job. `multix_model_review` chỉ xuất hiện khi có binding `MULTIX_REVIEWS`,
còn các tool thư viện chỉ có khi server có thư viện media.

## Chạy lệnh CLI

`multix_run` nhận đúng lệnh và option bạn vẫn gõ trên máy, dưới dạng JSON:

- `command`: đường dẫn lệnh, ví dụ `"gemini generate"` hoặc `"media optimize"`.
  Không chạy được `multix check` và `multix update`.
- `options`: option theo tên dài, không có dấu gạch ngang. Giá trị là chuỗi,
  số, `true` cho cờ (kể cả cờ `no-*`), hoặc danh sách cho option lặp lại được.
- `args`: các positional, theo thứ tự.
- `inputs`: URL `https://` công khai cho option và positional nhận file, theo
  tên của chúng. Container tải các file này về (tối đa 10 file, mỗi file
  200 MB) và truyền đường dẫn cục bộ cho CLI. Đường dẫn file thường bị từ
  chối. Ở chỗ provider nhận asset ID của chính nó, có thể truyền `asset:<id>`
  làm giá trị. Với mode reference của `openrouter image-to-video`, truyền mảng
  HTTPS public có thứ tự ở `inputs["ref-image"]`; không đặt path vào
  `options`. File trong [thư viện media](/vi/guides/media-library/#dùng-file-của-bạn-trong-lệnh)
  của bạn được truyền ở đây bằng tham chiếu, `multix://media/med_…` hoặc
  `@project/alias`, không bằng liên kết; kết quả liệt kê file đó trong
  `media_inputs`. Mode frame vẫn dùng `options["image-url"]` và tùy chọn
  `options["last-frame-url"]`. Chỉ truyền `true` cho
  `options["generate-audio"]` hoặc `options["no-generate-audio"]` khi model
  được chọn hỗ trợ điều khiển đó.
- `wait_seconds`: thời gian lệnh gọi chờ job, tính từ lúc gọi nên đã gồm cả
  thời gian khởi động container (0–40, mặc định 25).
- `estimate`: `true` ước tính chi phí như `--estimate` của CLI và trả về
  `{ estimate_only, command, estimate, budget? }` mà không khởi động job. Giá
  tính cả thời lượng, độ dài hoặc độ phân giải do server tự điền.
- `max_cost_usd`: số ≥ 0. Job không khởi động trừ khi chi phí nằm trong giới
  hạn, theo cùng quy tắc với `--max-cost` của CLI; khi bị từ chối, lệnh gọi trả
  về lỗi của tool. Lần chạy mà giới hạn không chặn được cần trường này khi
  server chạy chúng ở chế độ `budget` (xem bên dưới).
- `cost_policy`: `"strict"` (mặc định, chỉ chấp nhận mức trần đã chứng minh)
  hoặc `"estimate"` (chấp nhận mức cao ước tính). Xem
  [Chi phí](/vi/reference/for-ai-agents/#chi-phí-ước-tính-giới-hạn-chi-tiêu-và-biên-nhận)
  để biết lệnh nào có bảng giá.
- `preset`: [preset model](/vi/guides/model-presets/) dùng để lấy model khi
  không có `options.model` (mặc định: preset mặc định của bạn; `"none"`: không
  dùng preset). Khi đó kết quả có trường `preset` (`name`, `task`, `model`).
  Model của preset vẫn qua cùng giới hạn model, spend guard và bước kiểm tra
  chi phí trước như model bạn tự truyền.

Gọi `multix_catalog` kèm group để xem chính xác lệnh nhận option nào và option
nào là file. Ví dụ một lệnh gọi:

```json
{
  "command": "gemini analyze",
  "options": { "prompt": "Tóm tắt clip này thành ba gạch đầu dòng" },
  "inputs": { "files": "https://cdn.example.com/clip.mp4" },
  "wait_seconds": 40
}
```

Kết quả luôn có cùng dạng:

```json
{
  "job_id": "4b0c…",
  "status": "succeeded",
  "outputs": [{ "name": "frame.png", "url": "https://…", "bytes": 48213 }],
  "stdout": "…",
  "stderr_tail": "",
  "exit_code": 0
}
```

`status` là `running`, `succeeded`, `failed`, `timed_out` hoặc `canceled`. Khi
còn `running`, kết quả có gợi ý `next`: gọi `multix_job_status` với `job_id`
mỗi 10–30 giây. Một giới hạn 30 phút áp dụng cho toàn bộ job: tải input, chạy
CLI và tải output lên. Bản ghi của job được giữ 7 ngày. Chỉ tài khoản đã khởi
chạy job mới đọc hoặc hủy được job đó.

**Webhook thay cho polling.** Script hoặc dịch vụ cũng có thể được báo khi job
kết thúc: đăng ký một endpoint https bằng [API key của tài khoản](#api-key-cho-rest-api)
và server sẽ POST một sự kiện có chữ ký (`multix.job.completed`, `failed`,
`canceled`, `timed_out`, cùng `multix.asset.ready` cho mỗi output đã lưu). Sự
kiện chỉ mang ID và trạng thái cuối, nên hãy đọc output bằng
`multix_job_status` khi nhận được sự kiện; polling vẫn là phương án dự phòng.
Xem [Webhook sự kiện job](/vi/guides/rest-api/#webhook-sự-kiện-job).

**Số job đồng thời.** Mỗi tài khoản chạy tối đa **2** job cùng lúc
(`MULTIX_MAX_JOBS_PER_ACCOUNT`). Lệnh `multix_run` tiếp theo báo lỗi
`busy: you already have 2 running jobs; wait for one to finish or cancel it`
cho đến khi một job kết thúc; nếu cần, hủy bớt bằng `multix_job_cancel`. Suất
chạy của job được trả lại khi job kết thúc, và tự giải phóng sau khoảng 45 phút
nếu job bị mất. Khi server đã chạy đủ `MULTIX_MAX_JOBS_TOTAL` job (mặc định 10)
trên mọi tài khoản, lệnh gọi báo lỗi `server at capacity`; hãy thử lại sau vài
phút.

**Lỗi ngân sách.** Đặt `max_cost_usd` cạnh `command`, không đặt trong `options`.
Không job nào được khởi động khi lệnh gọi lỗi với một trong các mã sau:

- `BUDGET_REQUIRED`: lần chạy cần `max_cost_usd` nhưng lệnh gọi không có.
- `BUDGET_UNPROVEN`: không rõ giá, hoặc giá chưa phải mức trần đã chứng minh.
  Thông báo nêu lý do và tên tùy chọn chưa có giá. Tăng ngân sách không giúp được.
- `BUDGET_EXCEEDED`: giá trong thông báo vượt `max_cost_usd`.

**Mã lỗi.** Lệnh gọi tool lỗi giữ thông báo dạng text và thêm
`structuredContent.error` gồm `code`, `retryable` và `hint`, cùng bộ mã với
envelope `--json` của CLI (xem [Dành cho AI agent](/vi/reference/for-ai-agents/#exit-code-và-mã-lỗi)).
`busy` và `server at capacity` được trả về là `RATE_LIMITED` với
`retryable: true`. Job đã chạy nhưng lỗi báo `exit_code` khác 0, và
`stderr_tail` kết thúc bằng các dòng `code:`, `hint:` và `next:` của CLI, cho
biết nhóm lỗi.

**File đầu ra cần bucket.** Các file CLI ghi ra được tải lên bucket R2 hoặc tương thích S3 của bạn dưới
`<thư mục>/<hash tài khoản>/<job id>/<tên>` (thư mục là `multix` trừ khi bạn
chọn thư mục khác), và `outputs` liệt kê URL công khai
hoặc presigned của chúng. Mỗi job báo cáo tối đa 50 file, và file lớn hơn
500 MB được liệt kê với `url: null` thay vì được tải lên. Nếu bạn chưa lưu bucket, job vẫn chạy nhưng mỗi
output có `url: null` và kết quả kèm `note` nhắc bạn cấu hình lưu trữ đầu ra tại
`/dashboard`. stdout (gồm cả URL provider mà CLI in ra) vẫn được trả về trong
cả hai trường hợp. Key không bao giờ xuất hiện trong `stdout` hay
`stderr_tail`: giá trị các key đã lưu của bạn được thay bằng `[redacted]`.

Giới hạn của server cũng áp dụng cho `multix_run`: số output
(`MULTIX_MCP_MAX_OUTPUTS`), độ dài video (`MULTIX_MCP_MAX_VIDEO_SECONDS`, cũng
được gửi khi mặc định của lệnh video không rõ hoặc dài hơn), độ phân giải
(`MULTIX_MCP_ALLOWED_RESOLUTIONS`) và độ dài audio sinh ra
(`MULTIX_MCP_MAX_AUDIO_SECONDS`: `elevenlabs sfx --duration-seconds` và
`elevenlabs music --music-length-ms`; độ dài nhạc bị bỏ qua sẽ được gửi bằng
giới hạn, vì nếu không model tự chọn tới 10 phút).
Server tự chọn thư mục đầu ra, `--output`
phải là tên file thuần, option mà CLI ghép vào tên file (như
`elevenlabs voices design --output-prefix` hoặc mã ngôn ngữ khi lồng tiếng) chỉ
nhận chữ cái, chữ số, `_` và `-`, các lệnh ảnh OpenAI luôn dùng API driver,
các lệnh video Gemini luôn dùng Gemini Omni 1.2 Flash, các lệnh video Gemini và
BytePlus nhận một độ phân giải được phép (ưu tiên 720p) khi người gọi bỏ trống,
và giá trị `@file`
bị từ chối. Lệnh thay đổi chính tài khoản provider của bạn (ví
dụ xóa một giọng ElevenLabs) chạy như mọi lệnh khác, bằng key của bạn.

**Lần chạy giới hạn không chặn được.** Một số lần chạy tốn nhiều hơn những gì
các giới hạn trên nhìn thấy. `multix_catalog` đánh dấu chúng bằng
`uncapped_spend` (trên lệnh, hoặc trên option khiến lần chạy không bị giới
hạn):

- body request chuyển thẳng tới provider: `fal run`, `replicate run`,
  `atlas run`, `wavespeed run`, `--input` của `fal 3d` và `wavespeed 3d`, `heygen run`, `topview run`, `--input` của `replicate image`
  và `replicate video`, `--input` / `--text-field` của `fal tts`,
  `--param` của `sume image`, `--provider-options` của `openrouter tts`, và
  `--flags` (cờ model thô) của `byteplus generate-3d`;
- lần chạy tính tiền theo độ dài nguồn hoặc kịch bản: `heygen video`,
  `heygen translate`, `heygen lipsync`, `elevenlabs dub`, `topview
  video-avatar`, `topview product-avatar`, và `heygen video-agent` /
  `heygen template`, nơi agent hoặc template quyết định độ dài, và
  `elevenlabs music` khi có `--plan`, nơi thời lượng các đoạn quyết định độ dài;
- lần chạy dài hơn mức giới hạn thời lượng chặn được: `topview url-to-video`
  và `topview materials-to-video` (video 15-60 giây);
- `sume video`, nơi dòng catalog của model quyết định giá, còn model lip-sync
  và phụ đề tính tiền theo độ dài media nguồn;
- `atlas image`, `atlas image-to-image`, `sume image` và `replicate image`
  khi không có `--num-images` / `--num-outputs`, lúc đó model tự chọn số
  output. Truyền số
  lượng (tối đa `MULTIX_MCP_MAX_OUTPUTS`) giúp lần chạy được giới hạn trở lại;
- `fal video`, lệnh không có `--resolution`: model tự chọn độ phân giải;
- `atlas video`, `atlas image-to-video`, `replicate video`,
  `openrouter image-to-video` và `heygen model-video` khi không có
  `--resolution`, lúc đó độ phân giải mặc định của model được dùng. Truyền một
  giá trị trong `MULTIX_MCP_ALLOWED_RESOLUTIONS` giúp lần chạy được giới hạn
  trở lại, với model nhận độ phân giải (một số model Atlas không nhận, nên
  luôn không bị giới hạn). Với `openrouter image-to-video`, giá trị này là yêu
  cầu mà model có thể làm tròn;
- option quyết định giá mỗi ảnh mà không giới hạn nào của operator chặn được:
  `--size` của `gemini generate` / `image-to-image` và `byteplus generate` / `image-to-image`,
  `--size` / `--quality` của `openai generate` / `image-to-image`; `--size` /
  `--resolution` của `atlas image` / `image-to-image`; `--image-size` của
  `openrouter generate` và `fal image`; `--width` / `--height` của `leonardo
  generate` / `image-to-image`, `--alchemy` / `--ultra` của `leonardo
  generate`, `--multiplier` của `leonardo upscale` và `--ratio` của `runway
  image`. Bỏ trống option, hoặc truyền đúng `default` mà `multix_catalog` liệt
  kê cho option đó, thì lần chạy vẫn được giới hạn;
- `--model` của `gemini generate-music`, option quyết định giá mỗi bài
  (`lyria-3.5` đắt gấp đôi model clip mặc định, `lyria-4` gấp hai lần rưỡi).
  Option này không có `default`
  được liệt kê, nên mọi `--model` đều khiến lần chạy không được giới hạn; bỏ
  trống để dùng model clip.

Operator quyết định điều kiện cho các lần chạy này bằng
`MULTIX_MCP_UNCAPPED_SPEND`. Ở chế độ `budget` (mặc định), lệnh gọi phải có
`max_cost_usd` và job chỉ khởi động khi ước tính giá chứng minh lần chạy nằm
trong mức đó (`cost_policy` được coi là `strict` với các lần chạy này, vì ước
tính không nhìn thấy phần không bị giới hạn). Trong số này,
`openrouter tts` (với model đã biết giá), `gemini generate-music` (giá cố
định mỗi bài cho từng model), và `fal run` hoặc `fal 3d` với
[model có giá](/vi/reference/for-ai-agents/) (Meshy 7.5; Kling 4.5 Preview qua
`fal run`) có giá đã chứng minh; `budget` từ chối lần chạy không có giá (đóng
thay vì mở). `deny` luôn từ chối;
`allow` chạy như trước, bằng key của chính người gọi. Lệnh gọi `estimate: true` luôn được trả
lời ở mọi chế độ vì nó không khởi động gì. REST API (`POST /api/v1/jobs`) nhận
cùng các trường `max_cost_usd` và `cost_policy` và áp dụng cùng quy tắc.

**Model ảnh.** Model quyết định giá mỗi ảnh, thường chênh tới cả chục lần giữa
các model, nên `--model` không bị đánh dấu là không giới hạn: làm vậy sẽ đẩy
gần như mọi lần tạo ảnh qua `MULTIX_MCP_UNCAPPED_SPEND`. Thay vào đó operator
giới hạn nó bằng `MULTIX_MCP_ALLOWED_IMAGE_MODELS`, danh sách các mục
`<group>:<model>` phân tách bằng dấu phẩy, ví dụ
`fal:fal-ai/flux/schnell,openai:gpt-image-2`. Mục có kèm group vì cùng một
model id có thể đắt hơn ở provider khác. Khi biến này được đặt, lệnh tạo ảnh có
`--model` chỉ chạy với model được liệt kê cho group của nó: `--model` của
caller, hoặc `default` mà `multix_catalog` liệt kê. Khi CLI tự chọn model lúc
chạy (không có default trong catalog), caller phải truyền một `--model` có
trong danh sách, và group không có mục nào bị từ chối. Không đặt thì mọi model
đều chạy. Các lệnh chuyển thẳng `run` (`fal run`, `replicate run`, ...) nhận
model qua positional và vẫn do `MULTIX_MCP_UNCAPPED_SPEND` quản lý, không phải
danh sách này. `cloudflare generate --steps` cũng đổi giá, với biên độ nhỏ hơn,
và không bị giới hạn.

**Model video.** Model cũng quyết định giá mỗi giây video, điều mà giới hạn thời
lượng và độ phân giải không chặn được. `MULTIX_MCP_ALLOWED_VIDEO_MODELS` hoạt
động như danh sách model ảnh, với các mục `<group>:<model>` riêng như
`byteplus:dreamina-seedance-2-0-260128`, cho các lệnh tạo video có `--model` (`fal video`,
`atlas video` và `image-to-video`, `replicate video`, `runway video`,
`byteplus video`, `image-to-video` và `reference-to-video`,
`minimax generate-video`, `leonardo video` và `image-to-video`,
`openrouter image-to-video`, `sume video`, `toapis video` và các lệnh video của
`gemini`). Server luôn dùng `gemini-omni-1.2-flash` cho các lệnh video Gemini.
Nếu giới hạn model, hãy thêm `gemini:gemini-omni-1.2-flash` vào danh sách kể cả
khi đã có bản 1.1. Không đặt thì mọi model đều chạy. Các lệnh video không có
`--model` (`cloudflare generate-video`, `heygen`, `topview`, `elevenlabs dub`)
không bị ảnh hưởng. Nếu danh sách của bạn còn các mục cũ
`byteplus:seedance-2.0`, `byteplus:seedance-2.0-fast` hoặc
`byteplus:seedance-2.0-pro`, hãy thay chúng bằng các ID có ngày
`byteplus:dreamina-seedance-2-0-260128` và
`byteplus:dreamina-seedance-2-0-fast-260128`.

**Thời lượng video Gemini.** Khi tạo hoặc nối dài video mà bạn bỏ qua
`duration`, `multix_run` gửi `min(5, MULTIX_MCP_MAX_VIDEO_SECONDS)` giây.
Chạy CLI trực tiếp thì mặc định là 10 giây. Khi tạo video, chọn số giây
nguyên từ 3 đến 15 trong giới hạn của server, hoặc từ 3 đến 10 nếu chỉ định
cả khung hình đầu và cuối.

`gemini edit-video` giữ nguyên thời lượng
video gốc và nhận clip dài tối đa 15 giây. Với `gemini extend-video`, `--duration`
và `MULTIX_MCP_MAX_VIDEO_SECONDS` áp dụng cho đoạn nối thêm (3–10 giây).
Video trả về gồm cả clip gốc. Server không đọc được thời lượng video đã lưu từ
`--interaction-id`, nên hãy kiểm tra tổng thời lượng trước khi nối tiếp.
Google giới hạn cả video ở 30 giây và tính phí từng lần gọi trên key Gemini của bạn.

**Leonardo.** `leonardo video` không có `--duration`: CLI yêu cầu các model
viết thường (`kling-2.6`, `hailuo-2_3`, `seedance-2.0` và các model khác trong
`leonardo video-models`) tạo 8 giây, còn các model viết hoa (`MOTION2`, `VEO3`,
`KLING2_1`, ...) tự chọn độ dài, tối đa 10 giây với Kling 2.1 và 2.5. Vì vậy
server từ chối lệnh này khi `MULTIX_MCP_MAX_VIDEO_SECONDS` nhỏ hơn 10.

**BytePlus Seedance.** `byteplus video`, `byteplus image-to-video` và
`byteplus reference-to-video` gửi `--resolution`, `--duration` và
`--aspect-ratio` tới BytePlus dưới dạng các token `--rs`, `--dur` và `--rt`
nằm trong nội dung prompt, nơi BytePlus đọc chúng như tham số của model. Để
prompt không thể ghi đè các giá trị đã bị giới hạn, server từ chối giá trị
`--prompt`, `--negative` hoặc `--aspect-ratio` có chứa `--` theo sau là một chữ
cái (chẳng hạn `--dur 12`); hãy đặt độ dài và độ phân giải bằng chính các
option của lệnh. `byteplus generate-3d` gửi tới cùng endpoint task và nối
`--flags` nguyên văn vào prompt, nên chỉ nhận các model 3D cho `--model`
(`hyper3d-gen2-260112`, `hitem3d-2-0-251223`).

**Runway.** `runway video` và `runway image` chạy được từ xa; truyền `--image`
và từng `--reference` dưới dạng URL `https://` trong `inputs`, còn `--duration`
bị giới hạn bởi `MULTIX_MCP_MAX_VIDEO_SECONDS`. Prompt không được bắt đầu bằng
`@`, nên hãy đặt chữ trước `@tag` (`"a portrait of @hero"`). `runway video`
mặc định không chờ, nên job kết thúc chỉ với task ID: đặt `"wait": true` trong
`options` để nhận video, hoặc chạy `runway status <id> --wait --download` sau.

**Sume và TopView.** Cả hai nhóm lệnh chạy được từ xa. Truyền các flag file
(của Sume là `--image`, `--end-image`, `--reference-image`, `--video` và
`--audio`; của TopView là các flag file của Legacy API và file của
`topview upload`) dưới dạng URL `https://` trong `inputs`. `sume estimate`
không upload gì, nên nhận media dưới dạng URL `https://` thông thường.
`sume image --num-images` và `topview product-anyshoot --count` bị giới hạn
bởi `MULTIX_MCP_MAX_OUTPUTS`, còn `sume video --resolution` bị giới hạn bởi
các độ phân giải được phép. `sume video --duration` không bị giới hạn và không được điền sẵn (model
không có thời lượng sẽ từ chối giá trị được điền, còn model lip-sync hiểu nó là
độ dài audio), nên mọi lần chạy `sume video` đều đi qua
`MULTIX_MCP_UNCAPPED_SPEND`; hãy truyền một `--duration` có trong dòng catalog
của model. `topview run --input` phải là JSON
viết trực tiếp, vì giá trị `@file` bị từ chối. `sume image`, `sume video`,
`topview run` và các lệnh Legacy của TopView trừ `product-avatar` mặc định
không chờ: đặt `"wait": true` trong `options`, hoặc tiếp tục sau bằng
`sume status <id> --wait --download`,
`topview status <kind> <taskId> --wait --download` hoặc
`topview prediction <id> --wait --download`. Xem
[Sume](/vi/commands/sume/) và [TopView](/vi/commands/topview/).

**3D trên fal.ai và WaveSpeedAI.** `fal 3d`, `wavespeed 3d`, `wavespeed run`,
`wavespeed status`, `wavespeed models` và `wavespeed upload` chạy được từ xa.
Truyền `--ref` dưới dạng URL công khai. `--model` của `fal 3d` và
`wavespeed 3d` phải là một preset của chúng (`multix wavespeed models`,
`multix models --task 3d`).
`wavespeed run --file` không dùng được từ xa; đưa URL vào `--input`. Xem
[WaveSpeedAI](/vi/commands/wavespeed/).

**ToAPIs.** `toapis image`, `toapis video`, `toapis upload`, `toapis status`,
`toapis models` và `toapis quote` chạy được từ xa. Truyền `--image`,
`--first-frame` và `--last-frame` dưới dạng URL công khai. Job giới hạn
`--count`, `--duration` và `--resolution`; một trường `--param` được tính là
chi phí không giới hạn. Xem [ToAPIs](/vi/commands/toapis/).

**IteraCompute.** `iteracompute image`, `iteracompute edit`,
`iteracompute estimate` và `iteracompute models` chạy được từ xa. Truyền
`--image` và `--mask` dưới dạng URL `https://` công khai. Job giới hạn
`--count` và `--area`; một trường `--param` được tính là chi phí không giới
hạn. Xem [IteraCompute](/vi/commands/iteracompute/).

**Meta.** `meta image`, `meta edit`, `meta video`, `meta status`,
`meta transcribe`, `meta segment` và `meta models` chạy được từ xa. Truyền
`--image`, `--ref-image`, `--ref-video`, `--ref-audio`, `--previous-video`,
`--input` và `--video` dưới dạng URL `https://` trong `inputs`. Job giới hạn
`--count` cho ảnh, `--duration` và `--resolution` cho video (khi bỏ trống
resolution, job điền một giá trị được phép). `--ref-video`, `--previous-video`
và `meta segment --video` được tính là chi phí không giới hạn, vì Meta tính
phí theo độ dài hoặc số khung hình của video đầu vào. Xem [Meta](/vi/commands/meta/).

**Speech.** `speech generate` phải nêu `--provider`. Job chỉ nhận key của các
provider được nêu trong `--provider` và `--fallback`, không phải mọi key speech
bạn đã lưu. Truyền `--text-file` dưới dạng URL `https://` trong `inputs`.
`speech models --ready` bị từ chối khi chạy từ xa vì nó sẽ mô tả container;
thay vào đó `multix_catalog` báo `has_keys` theo key bạn đã lưu. Xem
[Lệnh speech](/vi/commands/speech/).

### Không hỗ trợ từ xa

- File cục bộ: thay bằng URL `https://` công khai trong `inputs`.
- Tính năng tương tác hoặc chỉ chạy cục bộ: `multix update`, `multix check`,
  Codex image driver, `--stdin-ext`, và đọc giá trị từ `@file`.
- Chọn nơi lưu file: server tự đặt thư mục đầu ra. Hãy tải output từ URL lưu trữ.
- Khi không chạy được job, bạn vẫn đọc được skill dựng sẵn. Nếu đã kết nối
  thư viện, bạn có thể đọc kết quả QA đã lưu nhưng chưa thể chấm video mới.
- Các lệnh `multix catalog`: chúng đọc usage và review cục bộ của bạn. Hãy dùng
  `multix_model_catalog` để xem offering, giá và so sánh, và
  `multix_model_discovery` để xem provider đang niêm yết gì.

## Tài khoản và credential

Server hỗ trợ **nhiều tài khoản**. Mỗi người đăng nhập bằng GitHub và lưu
provider key của riêng mình trong dashboard tại `/dashboard`. Mỗi request MCP
chạy bằng key của tài khoản đã phê duyệt kết nối, nên mỗi người tự tiêu credit
của mình. Người vận hành không đặt provider key trên Worker, và key đặt ở đó sẽ
bị bỏ qua.

- **Ai được đăng nhập:** chỉ người dùng GitHub có trong `MULTIX_ALLOWED_USERS`.
  Danh sách được kiểm tra khi đăng nhập và ở mọi request dashboard và `/mcp`,
  nên xóa một tên sẽ cắt luôn các kết nối hiện có của tài khoản đó.
- **Lưu key:** key được mã hóa bằng AES-GCM (khóa `SECRETS_ENCRYPTION_KEY`,
  gắn với tài khoản và tên key) và lưu trong namespace `ACCOUNTS_KV`.
  Dashboard chỉ cho biết key đã được đặt hay chưa và khi nào; giá trị đã lưu
  không bao giờ được hiển thị lại. KV chỉ nhất quán dần, nên key mới thêm hoặc
  vừa xóa có thể mất khoảng một phút để đến mọi location của Cloudflare.
- **Token GitHub:** chỉ dùng một lần để đọc hồ sơ và email đã xác minh, rồi bị
  bỏ đi. multix lưu GitHub user ID, login, tên, URL avatar và các email đã xác
  minh.
- **Những key nào:** dashboard có ô nhập cho mọi tên biến môi trường chứa key
  mà CLI đọc, nhóm theo provider kèm liên kết đến trang tạo key (Gemini,
  OpenRouter, OpenAI, MiniMax, Leonardo.Ai, BytePlus với `ARK_API_KEY` làm tên
  dự phòng, ElevenLabs, fal.ai, Atlas Cloud, Replicate với `REPLICATE_API_KEY`
  làm tên dự phòng, Runway với `RUNWAYML_API_SECRET` mang nhãn "API secret",
  HeyGen, Sume, TopView với `TOPVIEW_API_KEY` và `TOPVIEW_UID`, TopView
  Platform, ToAPIs, WaveSpeedAI, IteraCompute và Meta), cùng account ID, API token và AI Gateway ID (tùy chọn) của
  Cloudflare Workers AI. `TOPVIEW_UID` là account ID chứ không phải secret,
  nên được nhập bằng ô văn bản thường thay vì ô mật khẩu. Một job `topview`
  nhận cả ba giá trị TopView; các lệnh Legacy cần `TOPVIEW_API_KEY` và
  `TOPVIEW_UID`, các lệnh API Platform cần `TOPVIEW_PLATFORM_API_KEY`.

### API key cho REST API

Trong mục **Khóa API** ở `/dashboard`, bạn có thể tạo, thu hồi hoặc
[chỉnh quyền](/vi/guides/rest-api/#scope) cho API key của tài khoản.
Mỗi key (`mxk_…`) chỉ hiển thị một lần. Mỗi tài khoản có tối đa 10 key.
Script và CI dùng các key này để quản lý provider key, nơi lưu đầu ra và chạy
job qua [REST API](/vi/guides/rest-api/) tại `/api/v1` mà không cần MCP.
Xem tài liệu tham chiếu tại `/api/docs`.

### Lưu trữ đầu ra

Mỗi tài khoản cũng có thể lưu bucket của riêng mình: Cloudflare R2 hoặc bất kỳ
dịch vụ tương thích S3 nào (ví dụ AWS S3, Backblaze B2 hay một MinIO công
khai). `multix_run` tải mọi file đầu ra lên đó; không có bucket thì job vẫn
chạy nhưng không trả về URL file.

1. Tạo một bucket và credential có quyền đọc, ghi object trên bucket đó. Với
   Cloudflare, đó là một R2 API token có quyền **Object Read & Write** trên
   bucket. Nên dùng credential chỉ cấp quyền cho một bucket: token toàn tài
   khoản truy cập được mọi bucket.
2. Trong thẻ **Lưu trữ đầu ra** (**Output storage**) tại `/dashboard`, nhập
   một trong hai:
   - **R2:** Cloudflare account ID (32 ký tự hex). Request được gửi tới
     `https://<account>.r2.cloudflarestorage.com/<bucket>` và ký với region
     `auto`.
   - **Endpoint tương thích S3:** origin `https://` của dịch vụ, ví dụ
     `https://s3.eu-west-1.amazonaws.com` (không có path, query, credential
     hay port). Host phải là tên miền công khai: IP literal, `localhost`, tên
     nội bộ như `*.internal` hay `*.local`, và tên phân giải ra địa chỉ
     private, loopback, link-local hoặc địa chỉ dùng cho mục đích đặc biệt
     khác đều bị từ chối. **Region** (mặc định `us-east-1`) là region dùng để
     ký SigV4. **Kiểu địa chỉ bucket** là path-style
     (`https://host/bucket/key`, mặc định) hoặc virtual-hosted
     (`https://bucket.host/key`); tên bucket có dấu chấm cần path-style.

   Sau đó nhập access key ID, secret access key, tên bucket và, nếu muốn, một
   URL gốc công khai `https://` (custom domain hoặc địa chỉ `r2.dev` phục vụ
   bucket). **Đường dẫn thư mục** (mặc định `multix`) là thư mục trong bucket chứa file
   đầu ra, ví dụ `agents/outputs`. Chỉ dùng chữ, số, `.`, `_`, `-` và `/`
   (tối đa 256 ký tự, không có đoạn `.` hay `..`); dấu `/` ở đầu và cuối được
   bỏ đi.
3. **Kiểm tra và lưu**, với endpoint, trước tiên kiểm tra host mà server sẽ
   gọi chỉ phân giải ra địa chỉ công khai (qua DNS-over-HTTPS). Sau đó liệt kê
   bucket (`ListObjectsV2`, một key), tải lên một object rỗng
   `.multix-probe-*` vào thư mục đó rồi xóa nó. Nếu một bước thất bại thì
   không có gì được lưu; trang cho biết bước nào (endpoint không công khai,
   credential bị từ chối, không có bucket, credential chỉ đọc, không xóa được
   object thử, không kết nối được dịch vụ lưu trữ). Trình chạy job kiểm tra
   lại từng địa chỉ khi kết nối, nên một tên về sau phân giải ra địa chỉ
   private cũng bị từ chối lúc upload.

Thiết lập được lưu thành một bản ghi AES-GCM dưới `r2:<account>` trong
`ACCOUNTS_KV`, giống provider key; bản ghi R2 lưu trước khi có endpoint vẫn
hoạt động như cũ. Trang chỉ hiển thị tên bucket, host của endpoint và URL công
khai; khi thay thiết lập phải nhập lại secret. **Remove** sẽ xóa chúng.

#### Thời hạn liên kết và lưu giữ

Không có URL gốc công khai thì file đầu ra nhận liên kết `GET` presigned.
**Thời hạn link ký sẵn** (presigned) quy định liên kết có hiệu lực bao lâu: 60 đến
604800 giây (7 ngày, mức tối đa của SigV4 và là mặc định). Operator có thể hạ
mức trần cho mọi tài khoản bằng `MULTIX_OUTPUT_LINK_MAX_SECONDS` (xem
[Cấu hình](#cấu-hình)); thiết lập dài hơn của tài khoản bị cắt xuống mức này,
và dashboard cùng `GET /api/v1/storage` hiển thị thời hạn đang có hiệu lực.

Thời hạn liên kết không xóa gì cả. multix không bao giờ xóa file đầu ra khỏi
bucket của bạn: chúng còn đó cho tới khi bạn xóa. Để file tự hết hạn, thêm một
lifecycle rule cho thư mục đó trên bucket, ví dụ:

- **R2:** **Settings** của bucket → **Object lifecycle rules** → thêm rule với
  prefix `multix/` xóa object sau số ngày bạn muốn.
- **AWS S3 và đa số dịch vụ tương thích S3:** một lifecycle configuration có
  `Filter` theo prefix và `Expiration` tính theo ngày, ví dụ
  `aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration '{"Rules":[{"ID":"expire-multix","Status":"Enabled","Filter":{"Prefix":"multix/"},"Expiration":{"Days":30}}]}'`.

Giữ prefix của rule đúng bằng thư mục của bạn để rule không đụng tới các object
khác trong bucket.

## Triển khai

Yêu cầu: Node 20+, tài khoản Cloudflare có zone cho tên miền của bạn, và
`wrangler` (đã có trong dev dependency của worker). Trình chạy CLI còn cần
[gói Workers Paid](https://developers.cloudflare.com/containers/pricing/)
(Containers) và Docker đang chạy trên máy triển khai: `wrangler deploy` build
`worker/container/Dockerfile` từ thư mục gốc của repository và đẩy image lên
Cloudflare.

1. **Tạo GitHub OAuth App** tại
   [github.com/settings/applications/new](https://github.com/settings/applications/new).
   Homepage URL: origin công khai của bạn (ví dụ `https://mcp.example.com`).
   Authorization callback URL: `<origin>/oauth/github/callback`.
2. **Tạo hai KV namespace** và điền ID vào `worker/wrangler.jsonc`
   (`OAUTH_KV` chứa OAuth client, grant và token đã hash; `ACCOUNTS_KV` chứa
   tài khoản và provider key đã mã hóa):

   ```bash
   cd worker
   npx wrangler kv namespace create OAUTH_KV
   npx wrangler kv namespace create ACCOUNTS_KV
   ```

3. **Sửa `worker/wrangler.jsonc`:** đặt `routes` theo host của bạn,
   và `MULTIX_PUBLIC_URL` là origin công khai. File trong repository đang cấu
   hình cho `multix.zuey.me`. Mục `containers` (class `MultixJobContainer`,
   instance type `basic`, tối đa 10 instance) và binding Durable Object
   `MULTIX_JOBS` bật `multix_run`. Để triển khai không kèm trình chạy CLI
   (không cần Docker, dùng được Workers Free), xóa `containers`,
   `durable_objects` và `exports`; khi đó chỉ `multix_catalog`,
   `multix_model_catalog`, `multix_model_discovery` và `multix_skills` được liệt kê (chỉ có skill dựng sẵn).
   Binding `MULTIX_JOB_QUOTA` (class `AccountJobQuota`) giữ số job đang chạy
   theo từng tài khoản và trên toàn server, và phải đi cùng `MULTIX_JOBS`.
   Binding `MULTIX_EVENTS` (class `AccountEvents`) giữ
   [subscription webhook](/vi/guides/rest-api/#webhook-sự-kiện-job) và các lần
   gửi của từng tài khoản, tạo qua REST API lẫn
   [MCP Events](#mcp-events-giao-thức-2026-07-28); thiếu binding này, các route
   `/api/v1/events` trả về `503` và `server/discover` không cung cấp events.
   Binding `MULTIX_SKILLS` (class `AccountSkills`) giữ các
   [skill](#skill) riêng tư và skill nhóm của từng tài khoản; thiếu binding
   này, server chỉ cung cấp skill dựng sẵn, `multix_skills_manage` và
   `multix_workflow` không được liệt kê, và các route `/api/v1/skills` cùng các
   route workflow trả về `503`. Binding `MULTIX_REVIEWS` (class
   `CatalogReviews`, một object cho mỗi server) giữ các
   [review danh mục team và public](/vi/commands/catalog/#review-team-và-public);
   thiếu binding này, `multix_model_review` không được liệt kê, view `reviews`
   cùng các route `/api/v1/model-reviews` và `/api/v1/model-notes` trả về
   `503`, và `recommend` không có rating chung.
4. **Đặt secret** và triển khai:

   ```bash
   npm ci --prefix worker
   cd worker
   npx wrangler login
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET
   openssl rand -base64 32 | npx wrangler secret put SECRETS_ENCRYPTION_KEY
   # Login GitHub hoặc email đã xác minh được phép đăng nhập, phân tách bằng dấu phẩy
   npx wrangler secret put MULTIX_ALLOWED_USERS
   cd ..
   npm run deploy:mcp
   ```

Giữ kỹ `SECRETS_ENCRYPTION_KEY`: thay khóa này khiến mọi provider key đã lưu
không đọc được nữa. Các key đó sẽ được coi là chưa lưu (`has_keys: false`
trong `multix_catalog`) cho đến khi mỗi
tài khoản lưu lại key. Thay `SESSION_SECRET`
sẽ đăng xuất mọi người khỏi dashboard.

Kiểm tra server (endpoint này công khai và chỉ trả về `{ "ok": true }`):

```bash
curl https://mcp.example.com/health
```

### Dùng chung host với site khác

Worker chỉ cần các path: `/mcp`, `/dashboard`, `/oauth/*`,
`/.well-known/oauth-*`, `/health`, `/api/*` và `/models*` ([danh sách model và giá](/vi/commands/catalog/#giá-trên-web) công khai). Route theo path được ưu tiên hơn Custom
Domain trên cùng host, nên một Worker khác (ví dụ site tài liệu) vẫn phục vụ
mọi path còn lại. `multix.zuey.me` được thiết lập theo cách này.

### Chạy cục bộ

Tạo GitHub OAuth App thứ hai với callback
`http://localhost:8787/oauth/github/callback`. Sao chép
`worker/.dev.vars.example` thành `worker/.dev.vars` (đã được git-ignore), điền
giá trị, rồi chạy:

```bash
npm run dev:mcp   # http://localhost:8787/mcp và /dashboard
```

### Tự host không cần Cloudflare

Cùng server này cũng chạy được thành một container Node.js với lưu trữ SQLite
và đăng nhập bằng username và mật khẩu (tùy chọn), trên Docker hoặc Kubernetes,
không cần tài khoản Cloudflare. Với `MULTIX_LOCAL_JOBS=true`, bản này chạy
`multix_run` và các tool job ngay trong container đó, mặc định mỗi lúc một job. Xem [Server tự host](/vi/guides/self-hosted-server/).

## Kết nối client

1. Đăng nhập tại `<origin>/dashboard` và lưu các provider key bạn muốn dùng.
2. Thêm server vào bất kỳ MCP client nào hỗ trợ server từ xa với OAuth
   (Claude, Claude Code, Cursor, VS Code, …). Client tự đăng ký, mở trình
   duyệt để đăng nhập GitHub, và yêu cầu bạn phê duyệt kết nối.

Với Claude Code:

```bash
claude mcp add --transport http multix https://mcp.example.com/mcp
```

Sau đó chạy `/mcp` trong Claude Code và chọn **Authenticate**. Client khác:

```json
{
  "mcpServers": {
    "multix": { "type": "http", "url": "https://mcp.example.com/mcp" }
  }
}
```

Các client đã kết nối hiện trong dashboard, nơi nút **Disconnect** thu hồi
quyền truy cập của chúng. `multix_catalog` báo `has_keys: false` cho group
mà bạn chưa lưu key; hãy lưu key trong dashboard trước khi chạy lệnh của group
đó.

Luồng thường gặp, ví dụ tạo video: `multix_catalog` → `multix_catalog` kèm
group (như `replicate`) → `multix_run` → gọi lại `multix_job_status` mỗi
10–30 giây đến khi `status` là `succeeded`, `failed`, `timed_out` hoặc
`canceled` → đọc `outputs`.

## MCP Events (giao thức 2026-07-28)

Server hỗ trợ hai phiên bản giao thức MCP trên cùng endpoint `/mcp`:

- **Client đời 2025** (handshake `initialize`, mọi phiên bản giao thức 2025)
  vẫn nhận các tool y như trước. Không có gì thay đổi với các client này.
- **Client 2026-07-28** thương lượng qua `server/discover` và gửi phiên bản
  giao thức trong mỗi request. `server/discover` liệt kê `2026-07-28` và, khi
  Worker có binding `MULTIX_EVENTS`, capability `events`, để
  client đăng ký
  [MCP Events](https://developers.openai.com/plugins/build/mcp-events) bằng
  `events/list`, `events/subscribe` và `events/unsubscribe`.

| Sự kiện | Khi nào |
|---|---|
| `multix.job.completed` | Một job `multix_run` bạn khởi chạy đã thành công. |
| `multix.job.failed` | Job thất bại. |
| `multix.job.canceled` | Job bị hủy. |
| `multix.job.timed_out` | Job hết thời gian. |
| `multix.asset.ready` | Một file output của job đã được lưu vào bucket đầu ra của bạn. |

Mọi sự kiện nhận một tham số tùy chọn, `job_id`, để chỉ theo dõi một job bạn
sở hữu; bỏ trống thì subscription áp dụng cho mọi job của bạn. `events/list`
trả về `payloadSchema` của từng sự kiện: cùng phần `data` với
[webhook REST](/vi/guides/rest-api/#webhook-sự-kiện-job) (id, trạng thái cuối,
lệnh, provider, thời điểm, exit code, tên và kích thước file output), không bao
giờ chứa key, prompt, log hay URL đã ký.

Mỗi lần gửi là một `POST` với body MCP Events
`{ "eventId", "name", "timestamp", "data", "cursor": null }`, các header
`webhook-id` (bằng `eventId`), `webhook-timestamp`, `webhook-signature` và
`X-MCP-Subscription-Id`. Lần gửi thất bại được thử lại với backoff rồi chuyển
vào dead letter, giống subscription REST; hãy khử trùng lặp theo `eventId`.

Subscription chỉ dùng kiểu gửi **webhook**:

- Callback phải là `https://` ở cổng mặc định với host name công khai, và mọi
  địa chỉ mà tên đó phân giải ra phải là địa chỉ công khai. IP literal,
  credential trong URL, tên kiểu `localhost` và địa chỉ private, loopback,
  link-local, CGNAT, ULA bị từ chối với `-32602`, trước khi gửi bất cứ thứ gì.
- Client cung cấp secret `whsec_` (base64 của 24–64 byte). Trước khi chấp nhận
  subscription, server POST một thông điệp đã ký
  `{ "type": "verification", "challenge": … }` (header
  [Standard Webhooks](https://www.standardwebhooks.com)) và chờ phản hồi 2xx
  trả lại đúng challenge trong 10 giây. Redirect không được đi theo. Nếu thất
  bại, server trả `-32015` kèm `data.reason` (`challenge_failed`, `timeout`,
  `connection_refused`, `http_4xx` hoặc `http_5xx`; host callback
  không phân giải được cũng báo `connection_refused`) và không lưu gì. Gia hạn
  một subscription còn hiệu lực với cùng callback và secret thì không xác minh
  lại.
- Đăng ký lại với cùng sự kiện, tham số và callback sẽ gia hạn subscription
  hiện có (cùng `id`). Khi đổi secret, server vẫn ký thêm bằng secret cũ trong
  một giờ. Thời hạn mặc định 24 giờ, được giới hạn trong khoảng 5 phút đến 7
  ngày; `ttlMs: null` nhận 7 ngày, không bao giờ vô hạn. Hãy gia hạn trước
  `refreshBefore`.
- Subscription MCP và REST dùng chung một kho cho mỗi tài khoản (Durable Object
  `AccountEvents`) và chung giới hạn 10 subscription đang hoạt động, nên không
  tài khoản nào đọc, gia hạn hay xóa được subscription của tài khoản khác.
  Chúng cũng hiện trong `GET /api/v1/events/subscriptions`, có
  `"source": "mcp"` và `job_id` khi chỉ theo dõi một job. Ngắt kết nối một
  client trong dashboard sẽ xóa các subscription client đó đã tạo hoặc gia hạn
  gần nhất, và trong 10 phút sau đó từ chối `events/subscribe` của client này
  bằng `-32600`, để một yêu cầu đang xử lý dở không tạo lại được subscription.
  Khi gia hạn mà subscription đã bị vô hiệu hóa hoặc hết hạn, server xác minh
  lại callback. Sự kiện cũ không được phát lại: `cursor` từ subscription trước
  sẽ nhận `truncated: true`.

`subscriptions/listen` không được hỗ trợ (danh sách tool cố định theo mỗi lần
triển khai).

## Skill

Server cung cấp một danh mục agent skill: các file hướng dẫn `SKILL.md` chỉ cho
agent cách dùng multix. Đọc một skill không bao giờ chạy hay kích hoạt nó, và
server không bao giờ thực thi file của skill.

Skill dựng sẵn chính là thư mục `skill/` của repository, được đóng gói vào
Worker lúc build (`npm run skills` trong `worker/`, tự chạy trước `dev`,
`build`, `typecheck`, `test` và `deploy`):

- `skill://multix/SKILL.md`: skill đầu vào, cùng nội dung mà package npm cài
  trên máy.
- `skill://multix/<name>/SKILL.md` cho các task skill `image-generation`,
  `video-production`, `video-qa`, `speech-production`, `media-qa`,
  `document-conversion` và `3d-generation`. Mỗi skill hướng dẫn agent chọn
  model theo thời gian thực bằng `multix models --task <task> --ready` hoặc
  `multix models --model <id>`.

Hai không gian URI nữa được dành cho skill của tài khoản, lưu theo từng tài
khoản trong Durable Object `AccountSkills` dưới dạng các revision bất biến với
file định địa chỉ theo nội dung (SHA-256): `skill://private/<name>/<file>` cho
skill của riêng bạn và `skill://team/<ownerId>/<name>/<file>` cho skill nhóm
bạn sở hữu hoặc được cấp quyền. Bạn tự xuất bản và chia sẻ chúng (xem
[Tự tạo skill của bạn](#tự-tạo-skill-của-bạn)). Skill của tài khoản khác không
bao giờ hiện ra, trừ khi tài khoản đó cấp cho bạn một skill nhóm và bạn đã thêm
nó: skill không tồn tại và skill bị cấm nhận cùng một câu trả lời.

### Client giao thức 2026-07-28

`server/discover` khai báo `resources` và extension
`io.modelcontextprotocol/skills` với `directoryRead: true`. Khi đó client gọi
được:

| Method | Trả về |
|---|---|
| `skills/list` | Các mục skill, 50 mục mỗi trang; gửi lại `nextCursor` (opaque) làm `cursor`. |
| `skills/get` `{ uri }` | Một mục skill, theo URI của file `SKILL.md`. |
| `resources/read` `{ uri }` | Một file của skill. |
| `resources/directory/read` `{ uri, cursor? }` | Các phần tử con trực tiếp của một thư mục skill; thư mục có mimeType `inode/directory`. |

Mỗi mục skill có `uri` (file `SKILL.md` của nó), `frontmatter` (nguyên văn
YAML, dưới dạng JSON), `resources` (`uri`, `digest` dạng `sha256:<hex>`,
`size`), và `_meta["me.zuey.multix/skill"]` gồm `id`, `version`, `revision`,
`manifestDigest`, `status`, `visibility`, `tags` và `capabilities`. Gợi ý cache
là 5 phút, `public`, khi chỉ có skill dựng sẵn, và 1 phút, `private`, khi có
cả skill của tài khoản.

Lỗi là JSON-RPC `-32602` với thông điệp cố định (như
`No skill is served at <uri>` hoặc `Invalid cursor`) và mã ổn định trong
`data.code`: `INVALID_URI`, `UNKNOWN_SKILL`, `NOT_FOUND`, `NOT_DIRECTORY` hoặc
`INVALID_CURSOR`.

### Client đời 2025

Các method của extension trả về `-32601`, nhưng `resources/list` liệt kê mọi
`SKILL.md` và `resources/read` đọc được mọi file. Tool `multix_skills`, có ở
cả hai phiên bản giao thức, đảm nhận phần còn lại:

- `{"action": "search", "query": "trim", "task": "video"}`: tìm skill theo
  từ khóa, theo task (một giá trị của `multix models --task`), hoặc cả hai.
- `{"action": "get", "uri": "skill://multix/media-qa/SKILL.md"}`: cùng mục
  như `skills/get`.
- `{"action": "read", "uri": "…", "revision": 3}`: một file văn bản. Truyền
  `revision` hoặc `digest` từ lần `get` trước để nhận `STALE_REVISION: …` nếu
  file đã thay đổi từ đó. File nhị phân trả về `BINARY_FILE: …`, file văn bản
  lớn hơn 256 KiB trả về `PAYLOAD_TOO_LARGE: …`; hãy đọc chúng bằng
  `resources/read`.

Lỗi của tool bắt đầu bằng cùng các mã ổn định, cộng thêm `STALE_REVISION`,
`BINARY_FILE` và `PAYLOAD_TOO_LARGE`.

### Skill nào mô tả CLI nào

Skill cài kèm package npm khớp với CLI bạn đã cài. Danh mục từ xa cung cấp
`skill/` của Worker đang được triển khai, và `version` của nó (trong
frontmatter và trong `_meta`) là phiên bản CLI của Worker đó. Khi hai bên khác
nhau, agent dùng server này nên theo danh mục từ xa, còn agent chạy CLI trên
máy nên theo skill cục bộ.

### Tự tạo skill của bạn

`multix_skills_manage` và các route REST dưới
[`/api/v1/skills`](/vi/guides/rest-api/#skill) tạo, xuất bản và chia sẻ skill
của riêng bạn. Cả hai dùng chung một đoạn code, nên cách kiểm tra, xung đột và
giới hạn đều giống nhau. Mọi thao tác ghi đều vào registry của chính bạn: không
tài khoản nào sửa được skill của tài khoản khác. Không thao tác nào ở đây chạy
skill; việc đọc vẫn dùng các method ở trên.

Quy trình, theo `action` của MCP (route REST trong ngoặc):

1. `save_draft` (`PUT /skills/{skill}/draft`): thêm hoặc thay `files` (một
   `path` kèm `text`, hoặc `base64` cho mọi loại file) và xóa các path trong
   `delete`. Bản nháp mới bắt đầu từ revision đang phục vụ, từ
   `from_revision`, hoặc từ chỗ không có file nào với `replace`. Bản nháp không
   bao giờ được phục vụ.
2. `get_draft` và `read_file` (`GET …/draft`, `GET …/files?path=`) hiển thị
   bản nháp; `read_file` kèm `revision` thì đọc một revision đã lưu.
3. `publish` (`POST …/publish`): bản nháp trở thành revision bất biến tiếp
   theo, được phục vụ tại `skill://private/<name>/SKILL.md`, hoặc tại
   `skill://team/<id tài khoản của bạn>/<name>/SKILL.md` khi `visibility` là
   `team`. `name` trong frontmatter của `SKILL.md` phải trùng tên skill. Có thể
   đặt `visibility`, `tags` và `capabilities` (task id hoặc `any`) cùng lúc;
   skill mới mặc định là `private`.

Số revision tăng dần theo từng skill và không bao giờ được dùng lại, kể cả sau
khi revision đó bị xóa. `revisions` và `revision` liệt kê và xem chi tiết
chúng; `set_current` (`POST …/current`) phục vụ một revision đã lưu khác (quay
lui hoặc tiến lên); `unpublish` ngừng phục vụ skill nhưng giữ các revision;
`delete_revision` xóa bất kỳ revision nào trừ revision đang phục vụ; `delete`
xóa skill cùng mọi revision, bản nháp và các quyền đã cấp. `update`
(`PATCH /skills/{skill}`) đổi `visibility`, `tags` và `capabilities`; đổi
visibility sẽ chuyển skill sang URI còn lại và thu hồi mọi quyền đã cấp.

Để không ghi đè thay đổi đồng thời, hãy gửi giá trị bạn đọc lần gần nhất
(`get` trả về `draft.digest` và `skill.current_revision`); nếu không khớp, thao
tác thất bại với `CONFLICT` (REST `409`):

- `expected_digest`: digest của bản nháp, trên `save_draft`, `discard_draft`
  và `publish`. Qua REST, `null` khi cập nhật bản nháp nghĩa là bạn cho rằng
  chưa có bản nháp.
- `expected_revision`: revision đang phục vụ, trên `publish`, `set_current`,
  `unpublish` và `update`. "Không có revision nào được phục vụ" là `0` qua MCP
  và `null` qua REST.

Chia sẻ trong nhóm là tùy chọn của người nhận. Chủ của một skill nhóm gọi
`grant` với một id tài khoản (`gh-<digits>`, chính là `id` của
`GET /api/v1/me`); `grants` liệt kê các quyền đã cấp và `revoke` thu hồi một
quyền. Việc cấp quyền không thêm gì vào danh mục của người nhận: người nhận gọi
`add_shared` với `uri` của skill (`skill://team/<owner>/<name>/SKILL.md`) để
liệt kê nó trong `skills/list` và `multix_skills`, và `remove_shared` để bỏ
nó. Trong `list`, skill được chia sẻ có `available: false` khi chủ skill đã thu
hồi quyền, ngừng phục vụ hoặc xóa skill. Một lần thu hồi chấm dứt việc liệt kê
đó, kể cả khi chủ skill cấp quyền lại; khi đó người nhận phải thêm lại.

Lỗi của tool bắt đầu bằng `INVALID_INPUT`, `NOT_FOUND` hoặc `CONFLICT` (REST
`400`, `404`, `409`). Giới hạn:

- mỗi tài khoản: 200 skill, 200 bản nháp và 200 skill được chia sẻ đã thêm;
- mỗi skill: 100 revision đã lưu (xóa bớt revision cũ để xuất bản thêm), 100
  quyền đã cấp, 512 file và 16 MiB, 1 MiB mỗi file;
- mỗi lần cập nhật bản nháp mang tối đa 8 MiB file sau khi giải mã.

Request MCP bị giới hạn 64 KiB, nên hãy chia file ra nhiều lần gọi
`save_draft`, và tải một file không vừa trong một request lên bằng
`PUT /api/v1/skills/{skill}/draft` (body tối đa khoảng 11 MiB).

### Workflow của skill

Một skill riêng tư hoặc skill nhóm có thể kèm file `multix.workflow.json` ở
thư mục gốc: một danh sách cố định các bước multix CLI với input có kiểu.
`multix_workflow` và các route REST dưới
[`/api/v1/workflow-*`](/vi/guides/rest-api/#workflow) chạy nó cho tài khoản của
bạn. Skill dựng sẵn không có workflow.

Dưới đây là phiên bản 1, một danh sách có các bước chạy lần lượt. Phiên bản 2 là
một đồ thị có các bước độc lập chạy cùng lúc; xem
[hướng dẫn Workflow](/vi/guides/workflows/). Cách cấp quyền và tool giống nhau cho
cả hai.

```json
{
  "version": 1,
  "description": "Draw a product shot, then restyle it",
  "inputs": { "subject": { "type": "string", "required": true, "max_length": 500 } },
  "steps": [
    { "id": "draw", "command": "gemini generate", "options": { "prompt": "{{inputs.subject}}" } },
    { "id": "restyle", "command": "gemini image-to-image",
      "options": { "prompt": "watercolor" }, "inputs": { "ref": "{{steps.draw.outputs[0]}}" } }
  ]
}
```

- `version` là `1` (hoặc `2` cho [đồ thị](/vi/guides/workflows/)); `description`
  không bắt buộc.
- `inputs` (tối đa 20) có `type` (`string`, `integer`, `number`, `boolean`
  hoặc `url`) và các trường tùy chọn `description`, `required`, `default`,
  `enum` (string, integer và number), `min` và `max` (integer và number), và
  `max_length` (string và url). Input `url` phải là URL `https://` công khai
  hoặc, khi bạn bắt đầu một lần chạy, một file trong
  [thư viện media](/vi/guides/media-library/#dùng-file-của-bạn-trong-lệnh).
- `steps` (1 đến 10 bước) có dạng `{ id, command, args?, options?, inputs? }`,
  giống dạng `multix_run` nhận. `command` phải là lệnh server chạy được.
- Giá trị có thể chứa `{{inputs.<name>}}` và `{{steps.<id>.outputs[<n>]}}`
  (URL output của một bước trước đó, nên cần [lưu trữ đầu ra](#lưu-trữ-đầu-ra)). Đường
  dẫn lệnh và tên option thì không. Mỗi giá trị luôn là một đối số, nên
  template không thể thêm flag hay đối số. Input tùy chọn không được truyền thì
  giá trị chứa nó bị bỏ đi.

Việc xuất bản từ chối manifest không hợp lệ (tối đa 64 KiB), và manifest được
kiểm tra lại trước mỗi lần chạy.

Đọc hay mô tả một skill không bao giờ chạy nó. Muốn chạy cần quyền do bạn cấp,
và chỉ cấp được qua REST bằng API key từ `/dashboard` có
[scope `workflows:authorize`](/vi/guides/rest-api/#scope)
(`POST /api/v1/workflow-authorizations`); MCP không cấp quyền được, nên model
không bao giờ tự cho phép mình chạy. Quyền gắn với id của skill, revision đang
phục vụ và digest của manifest mà `describe` trả về: revision mới, digest khác
hoặc skill được tạo lại đều làm quyền mất hiệu lực. Quyền có thể kèm
`max_cost_usd` để giới hạn chi phí của cả lần chạy: mọi bước phải có giá đã
biết với mức cao của ước tính nằm trong ngân sách còn lại, nên lệnh chưa có giá
không chạy được dưới giới hạn này. `cost_policy` (mặc định `strict`, hoặc
`estimate`) hoạt động như với [`multix_run`](#chạy-lệnh-cli). Với skill nhóm
được chia sẻ cho bạn, quyền là của chính bạn, không phải của chủ skill.

Các action của `multix_workflow`:

- `describe` (`uri`): các bước, input, revision và digest, và bạn đã cấp quyền
  cho chúng chưa; nếu chưa, kèm request REST để cấp quyền.
- `plan` (`uri`, `inputs`, `max_cost_usd`, `cost_policy`): chạy thử, không khởi
  động và không ghi lại gì: từng bước với lệnh, provider, model, thiết lập và giá
  (đã được chứng minh, ước tính hoặc chưa biết), tổng giá, và liệu lần chạy có bắt
  đầu được không.
- `run` (`uri`, `inputs`, `idempotency_key`, `reuse`): bắt đầu một lần chạy cùng
  các bước không phải chờ bước nào. Gọi lại với cùng key và cùng input sẽ trả về
  lần chạy đầu tiên (`replayed: true`). `reuse` (phiên bản 2) dùng kết quả giống
  hệt đã có thay vì trả tiền lại.
- `status` (`run_id`): lần chạy tiến lên khi được đọc: người đọc thu output của
  bước đã xong và khởi động các bước đang chờ nó. Poll đến khi là `succeeded`,
  `failed` hoặc `canceled`. Bước đang chờ một slot job trống vẫn ở `pending`.
  `unresolved_steps` (phiên bản 2) nêu các bước có thể đã tốn tiền
  [mà chưa rõ kết quả](/vi/guides/workflows/#khoản-phí-chưa-rõ).
- `record` (`run_id`): những gì đã chạy, để lưu lại: digest, model, hash, biên
  nhận, chi phí và bước nào đã đọc gì. Không có key hay link có chữ ký.
- `cancel` (`run_id`): dừng lần chạy và các job của nó.
- `list`: các lần chạy và các quyền đã cấp của bạn.

Mỗi bước là một job `multix_run` bình thường với key đã lưu của bạn, cùng
chính sách lệnh, giới hạn, URL guard và spend guard. Một bước bị chính sách từ
chối, một job thất bại, một quyền bị thu hồi hoặc một skill không còn phục vụ
revision đã được cấp quyền đều làm lần chạy thất bại trước khi job tiếp theo
khởi động. Mỗi tài khoản có tối đa 5 lần chạy đang hoạt động (nếu vượt thì
`busy`) và 50 lần chạy được lưu; các lần chạy đã kết thúc cũ nhất bị xóa trước.
Một lần chạy đang hoạt động không được cập nhật trong 24 giờ sẽ hết hạn (lần
chạy chỉ được cập nhật khi nó tiến lên, tức là khi một lần đọc thu kết quả của
bước đã xong hoặc khởi động job tiếp theo; một lần đọc chỉ thấy job hiện tại
vẫn đang chạy thì không tính): khi nó được đọc, danh sách lần chạy được đọc hoặc một
lần chạy mới bắt đầu, nó thất bại với lỗi `expired: …`, job hiện tại của nó bị hủy và slot hoạt động được giải
phóng. Lần chạy đã hết hạn không được tiếp tục; hãy bắt đầu lại.
Lỗi của tool bắt đầu bằng `INVALID_INPUT`, `NOT_FOUND`, `NOT_AUTHORIZED`,
`CONFLICT`, `busy` hoặc `UNAVAILABLE`.

## Cấu hình

Secret (đặt bằng `npx wrangler secret put <NAME>`):

| Secret | Tác dụng |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth App dùng để đăng nhập. |
| `SESSION_SECRET` | Ít nhất 32 ký tự. Ký cookie dashboard và token của form. |
| `SECRETS_ENCRYPTION_KEY` | Base64 của đúng 32 byte ngẫu nhiên. Mã hóa provider key đã lưu. |
| `MULTIX_DISCOVERY_WAVESPEED_KEY` | Key WaveSpeedAI tuỳ chọn, chỉ dùng để đọc danh sách model (`GET /api/v3/models`, không sinh nội dung) cho `multix_model_discovery`, `/api/v1/model-discovery` và `/models`. Không có key thì nguồn đó là `unavailable`. Key account đã lưu không bao giờ được dùng cho việc này. |
| `MULTIX_PRICE_FEED` | `off` để server ngừng đọc [feed giá bên thứ ba](/vi/commands/catalog/#báo-giá-từ-bên-thứ-ba) từ GitHub mỗi ngày một lần; khi đó các view báo giá trả `503`, còn `show` và `/models` không có báo giá. Mặc định bật; không cần key. |
| `MULTIX_PRICING_FAL_KEY` | Key fal tuỳ chọn, chỉ dùng để đọc giá model của fal (`GET /v1/models/pricing`, không sinh nội dung) cho `/models`. Không có key thì các dòng fal ở đó dẫn link tới trang giá của fal. |
| `MULTIX_ALLOWED_USERS` | Login GitHub (không phân biệt hoa thường) hoặc email đã xác minh (mục có `@`) được phép đăng nhập, phân tách bằng dấu phẩy. Chưa đặt hoặc để trống thì không ai đăng nhập được. Đặt dưới dạng secret để danh sách (có thể chứa email) không nằm trong repository, và đổi được mà không cần deploy. |
| `MULTIX_REVIEW_MODERATORS` | Tùy chọn: các account được xóa mọi review hoặc ghi chú danh mục team và public, dưới dạng `github:<login>`, `local:<username>` hoặc account id (`gh-<digits>`, `local-…`); login trần bị bỏ qua. Không đặt: chỉ tác giả xóa bản ghi của mình. |

Nếu thiếu hoặc sai một trong bốn secret đầu, hoặc `MULTIX_PUBLIC_URL` không phải
origin `https://`, đăng nhập, trang phê duyệt và dashboard trả về `503` (fail
closed). `http://localhost` được chấp nhận khi phát triển cục bộ.

Đặt dưới dạng `vars` trong `worker/wrangler.jsonc`:

| Biến | Mặc định | Tác dụng |
|---|---|---|
| `MULTIX_PUBLIC_URL` | — (bắt buộc) | Origin công khai, ví dụ `https://mcp.example.com`. Dùng cho metadata OAuth, redirect và callback GitHub. |
| `MULTIX_MCP_MAX_OUTPUTS` | `4` (tối đa 10) | Số output tối đa (ví dụ `--num-images`) mỗi lần gọi `multix_run`. |
| `MULTIX_MCP_MAX_VIDEO_SECONDS` | `10` (tối đa 15) | Thời lượng video tối đa cho mỗi lần gọi (với `gemini extend-video` là đoạn nối tiếp mới). Khi caller bỏ qua thời lượng và mặc định của lệnh không rõ hoặc dài hơn, server gửi `min(5, giới hạn)` giây. |
| `MULTIX_MCP_MAX_AUDIO_SECONDS` | `30` (tối đa 300) | Độ dài audio sinh ra tối đa cho mỗi lần gọi: `elevenlabs sfx --duration-seconds` và `elevenlabs music --music-length-ms`. Độ dài nhạc bị bỏ qua được gửi bằng giới hạn (nếu không model tự chọn tới 10 phút), trừ khi có `--plan`; độ dài hiệu ứng âm thanh bị bỏ qua chỉ được gửi bằng giới hạn khi giới hạn thấp hơn mức tối đa 30 giây của nhà cung cấp. |
| `MULTIX_MCP_ALLOWED_RESOLUTIONS` | `480p,720p,768p,1080p` | Độ phân giải video caller được yêu cầu (`768p` là kích thước của HeyGen Video). Giá trị khác (ví dụ `4k`), do caller truyền hay là mặc định của lệnh, bị từ chối trước khi job bắt đầu. |
| `MULTIX_MCP_ALLOWED_VIDEO_MODELS` | mọi model | Danh sách mục `<group>:<model>` (ví dụ `byteplus:dreamina-seedance-2-0-260128`, khớp chính xác, phân tách bằng dấu phẩy) mà các lệnh tạo video của `multix_run` được dùng, qua `--model`, model do server ép buộc hoặc mặc định của lệnh trong catalog. Khi CLI tự chọn model lúc chạy, caller phải truyền một `--model` có trong danh sách; group không có mục nào bị từ chối. Xem [Chạy lệnh CLI](#chạy-lệnh-cli). |
| `MULTIX_MCP_ALLOWED_IMAGE_MODELS` | mọi model | Danh sách mục `<group>:<model>` (ví dụ `fal:fal-ai/flux/schnell`, khớp chính xác, phân tách bằng dấu phẩy) mà các lệnh tạo ảnh của `multix_run` được dùng, qua `--model` hoặc mặc định của lệnh trong catalog. Khi CLI tự chọn model lúc chạy, caller phải truyền một `--model` có trong danh sách; group không có mục nào bị từ chối. Các lệnh `run` chuyển thẳng do `MULTIX_MCP_UNCAPPED_SPEND` quản lý. |
| `MULTIX_MCP_UNCAPPED_SPEND` | `budget` | Lần chạy mà các giới hạn trên không chặn được (đánh dấu `uncapped_spend` trong `multix_catalog`): `budget` chỉ chạy khi có `max_cost_usd` mà ước tính giá chứng minh được (giá không rõ thì bị từ chối), `deny` từ chối, `allow` cho chạy. Giá trị khác được hiểu là `budget`. |
| `MULTIX_ROUTE_FALLBACK` | `false` | `true` cho phép người gọi `multix_route_run` yêu cầu `fallback`. Cần usage ledger. Hãy đọc [Bật fallback trên server](/vi/guides/provider-routing/#bật-fallback-trên-server) trước. |
| `MULTIX_MCP_ALLOWED_ORIGINS` | không có | Origin trình duyệt chính xác (ví dụ `https://app.example.com`) được phép gọi `/mcp`. Không hỗ trợ `*` hay wildcard khác: `*` chỉ khớp origin `*` theo nghĩa đen, thứ trình duyệt không bao giờ gửi. Sau khi access token được kiểm tra, request có header `Origin` khác nhận `403`; request không có `Origin` (client phía server) được chấp nhận. Origin trong danh sách nhận header CORS. Preflight `OPTIONS` được lớp OAuth trả lời cho mọi origin. |
| `MULTIX_OUTPUT_LINK_MAX_SECONDS` | `604800` (7 ngày; tối thiểu 60) | Thời hạn dài nhất của liên kết presigned cho file đầu ra của job. [Thời hạn liên kết](#thời-hạn-liên-kết-và-lưu-giữ) của từng tài khoản bị cắt xuống mức này. Biến này không bao giờ xóa file. |
| `MULTIX_LIBRARY_ENABLED` | bật | `false` tắt [thư viện media](/vi/guides/media-library/#tắt-thư-viện) cho mọi tài khoản. Job và file đã lưu không bị ảnh hưởng. |
| `MULTIX_MAX_JOBS_PER_ACCOUNT` | `2` (tối đa 50) | Số job `multix_run` một tài khoản được chạy cùng lúc. |
| `MULTIX_MAX_JOBS_TOTAL` | `10` (tối đa 1000) | Số job `multix_run` server được chạy cùng lúc trên mọi tài khoản. Giữ giá trị này không vượt `max_instances` của container trong `wrangler.jsonc`, là trần của nền tảng. |

Hai binding [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
trong `wrangler.jsonc` chặn lạm dụng; request vượt mức nhận `429`:

- `MCP_RATE_LIMITER`: khoảng 60 request mỗi phút cho mỗi tài khoản, dùng chung
  cho `/mcp` và REST API.
- `AUTH_RATE_LIMITER`: khoảng 30 request mỗi phút cho mỗi IP client ở các
  bước đăng nhập, yêu cầu ủy quyền, đăng ký client, cấp token, thao tác ghi
  trên dashboard và request REST API thiếu API key hoặc key không hợp lệ.

Các giới hạn này chỉ gần đúng: Cloudflare đếm theo từng location và bộ đếm chỉ
nhất quán dần, nên hãy xem chúng là lớp chống lạm dụng, không phải ngân sách
chính xác. Điều chỉnh `simple.limit`/`simple.period` tại đó. `namespace_id`
phải là duy nhất trong tài khoản Cloudflare của bạn. Nếu Worker khác đã dùng
`1001` hoặc `1002`, hãy chọn số nguyên khác, nếu không hai Worker sẽ dùng
chung bộ đếm.

## Mô hình bảo mật

- **Xác thực:** `/mcp` là protected resource OAuth 2.1, phục vụ bằng
  [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider).
  Client tìm thấy nó qua `/.well-known/oauth-protected-resource/mcp` và
  `/.well-known/oauth-authorization-server`, đăng ký động (`/oauth/register`)
  hoặc bằng Client ID Metadata Document, và dùng PKCE. Request không có access
  token hợp lệ nhận `401` kèm challenge `WWW-Authenticate`. Token được lưu dạng
  hash trong `OAUTH_KV`.
- **Đăng nhập và phê duyệt:** GitHub OAuth (có PKCE và `state`), sau đó là
  trang phê duyệt ghi tên client và địa chỉ redirect của nó. Tài khoản không có
  trong `MULTIX_ALLOWED_USERS` bị từ chối trước khi lưu bất cứ thứ gì.
- **Dashboard:** cookie có tiền tố `__Host-`, `Secure`, `HttpOnly`,
  `SameSite=Lax` và được ký HMAC, phiên kéo dài 7 ngày. **Sign out** kết thúc
  mọi phiên dashboard của tài khoản trên mọi thiết bị (có thể mất khoảng một
  phút để đến mọi location); kết nối MCP vẫn giữ cho đến khi bạn ngắt. Mọi form
  cần CSRF token theo phiên và header `Origin` cùng origin. Các trang gửi Content Security
  Policy chặt và `frame-ancestors 'none'`.
- **Cô lập tài khoản:** mỗi request `/mcp` chỉ tải key của tài khoản đã cấp
  token. Key không bao giờ xuất hiện trong trang, log hay kết quả tool.
- **Kiểm tra input:** mọi tham số tool được kiểm tra bằng schema zod (độ dài
  chuỗi, kích thước danh sách và số đều có giới hạn), và option của
  `multix_run` được đối chiếu với catalog lệnh của CLI. Body lớn hơn 64 KiB
  bị từ chối với `413`. JSON-RPC batch (body dạng mảng) bị từ chối với `400` /
  `-32600`, nên mỗi request HTTP luôn là một lần gọi tool và rate limit cũng
  giới hạn số lần gọi.
- **Chống SSRF:** mọi URL trong `inputs` của `multix_run` phải là `https://`
  trên cổng mặc định, với tên miền DNS công khai. Địa chỉ IP, credential trong
  URL, `localhost`, tên kiểu `.local`/`.internal` và host metadata của cloud bị
  từ chối trước khi job bắt đầu.
- **Giới hạn chi phí:** `multix_run` giới hạn số output, thời lượng video và
  độ phân giải video trên các option mà server biết cho từng lệnh (xem
  [Chạy lệnh CLI](#chạy-lệnh-cli)). Lần chạy mà các giới hạn đó không chặn
  được (body JSON chuyển thẳng, giá theo độ dài nguồn, số output hoặc độ phân
  giải do model chọn)
  bị từ chối trừ khi `max_cost_usd` chứng minh được giá, hoặc theo
  `MULTIX_MCP_UNCAPPED_SPEND`. Người gọi cũng có thể đặt `max_cost_usd` để từ
  chối mọi lần chạy có thể tốn hơn mức đó.
- **Log và che thông tin nhạy cảm:** lệnh gọi thành công được log ở mức `info`,
  chỉ gồm tên tool, lệnh (hoặc group của catalog), kết quả và độ trễ. Prompt không bao giờ
  được log thành một trường riêng. Lệnh gọi thất bại được log ở mức `warn` (lỗi
  dự kiến) hoặc `error`, kèm thêm trường `detail`. Trường này chứa thông báo lỗi
  từ bước kiểm tra input hoặc từ job, đã loại bỏ secret đã cấu hình,
  bearer token và query string của URL, và bị cắt ngắn. Vì vậy lỗi provider có
  lặp lại một phần prompt (ví dụ thông báo kiểm duyệt nội dung) có thể xuất
  hiện ở đó. Client nhận cùng nội dung đã làm sạch này.
- **Trình chạy CLI:** mỗi job `multix_run` có container riêng (một Durable
  Object cho mỗi job), chạy bằng user không phải root. Worker dựng danh sách
  tham số từ catalog lệnh của CLI và từ chối lệnh, option không có trong
  catalog, giá trị `@file`, đường dẫn file và ký tự NUL; giá trị được truyền
  dạng `--name=value`, positional nằm sau `--`, và CLI được chạy không qua
  shell. Tiến trình CLI chỉ nhận key của nhóm provider ứng với lệnh (với
  `speech generate` là các provider mà nó route tới), một thư
  mục home tạm mới và `MULTIX_DISABLE_HOME_ENV=1`. URL input đi qua cùng lớp
  chặn SSRF ở Worker và một lần nữa trong container ở mỗi lần redirect;
  container còn phân giải từng host và từ chối kết nối khi có bất kỳ địa chỉ
  nào là private, loopback, link-local, CGNAT hoặc ULA, và chỉ kết nối tới
  đúng các địa chỉ đã kiểm tra (tối đa 5 lần redirect). File đầu ra được
  stream lên bucket mà không nạp toàn bộ vào bộ nhớ. Thư mục tạm bị xóa khi job
  kết thúc, stdout và stderr được loại bỏ giá trị key rồi mới cắt còn 16 KB,
  và log chỉ ghi job ID và trạng thái. Bản ghi
  `job:<id>` trong `ACCOUNTS_KV` chứa chủ sở hữu, lệnh và thời điểm bắt đầu,
  không bao giờ chứa key.
- **Callback sự kiện:** khi đăng ký (MCP Events và REST API), server từ chối
  callback không công khai theo tên và theo mọi địa chỉ phân giải được (DNS
  over HTTPS), và kiểm tra địa chỉ lại ngay trước mỗi lần gửi, nên host bị trỏ
  sang địa chỉ private về sau (DNS rebinding) không nhận được gì: lần gửi được
  thử lại rồi cuối cùng chuyển vào dead letter. Request tới callback không bao
  giờ đi theo redirect, và chỉ loại lỗi xác minh được trả về hoặc ghi log.
  Worker không thể ghim kết nối vào đúng địa chỉ đã kiểm tra, nên tên đổi địa
  chỉ đúng giữa lúc kiểm tra và lúc kết nối thì không bị phát hiện.
- **MCP stateless:** không có MCP session. Mỗi request tạo một server mới với
  key của caller. Trạng thái OAuth và tài khoản nằm trong KV; subscription sự
  kiện nằm trong một Durable Object riêng cho từng tài khoản.

Trong CI, bundle Worker được kiểm tra để bảo đảm không chứa module `node:*`,
không import module có sẵn của Node theo tên trần (`fs`, `child_process`,
`path`, …), không có `commander` hay `execa`, và không có mã entry của CLI. Mã
nguồn Worker cũng được kiểm tra kiểu mà không có typings của Node.
