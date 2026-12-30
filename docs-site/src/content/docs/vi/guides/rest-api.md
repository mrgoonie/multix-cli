---
title: REST API và API key của tài khoản
description: Dùng REST API của multix MCP server từ script và CI bằng API key của tài khoản để quản lý provider key và lưu trữ đầu ra, đọc catalog CLI, chạy, theo dõi, hủy job CLI, nhận webhook có chữ ký khi job kết thúc, và tạo, chia sẻ skill.
---

[MCP server từ xa](/vi/guides/mcp-server/) còn cung cấp một REST API dạng JSON
tại `/api/v1` cho script và CI không dùng MCP. API làm việc trên cùng tài khoản
với dashboard và `/mcp`: cùng provider key, cùng bucket đầu ra, và cùng bộ chạy CLI
với `multix_run`, với cùng các bước kiểm tra input, giới hạn job và lọc bỏ key
khỏi output.

- Base URL của bản host sẵn: `https://multix.zuey.me/api/v1` (chỉ tài khoản
  GitHub được mời). Trên bản tự triển khai, base URL là `<origin>/api/v1`.
- Tài liệu tương tác: [`/api/docs`](https://multix.zuey.me/api/docs), được
  dựng từ tài liệu OpenAPI 3.1 công khai tại
  [`/api/v1/openapi.json`](https://multix.zuey.me/api/v1/openapi.json). Tài
  liệu OpenAPI là nguồn chuẩn cho schema của request và response; trang này
  giải thích cách dùng chúng.

## Tạo API key

1. Đăng nhập tại `/dashboard`.
2. Trong mục **Khóa API**, nhập tên (ví dụ `laptop` hoặc `CI`, 1–64 ký tự in
   được), chọn [quyền (scope)](#scope) của key rồi chọn **Tạo khóa API**.
3. Sao chép key (`mxk_…`) ngay. Key chỉ hiển thị **một lần**; server chỉ lưu
   mã băm SHA-256 của key, nên key bị mất không thể khôi phục. Hãy thu hồi nó
   và tạo key khác.

Mỗi tài khoản có tối đa **10** key. Danh sách hiển thị tên, vài ký tự đầu, quyền
và thời điểm tạo của từng key. Khi bạn chọn **Thu hồi**, key có thể vẫn dùng được
thêm khoảng một phút ở một số nơi trong lúc Cloudflare đồng bộ dữ liệu.

Khi có đủ mọi quyền, API key có thể xem bạn đã cấu hình key của nhà cung cấp
nào, đổi provider key và nơi lưu đầu ra, chạy job tiêu credit của bạn và thu hồi
API key. Hãy bảo vệ key như mật khẩu. Lưu key trong kho secret hoặc biến môi
trường và tránh ghi vào mã nguồn.

## Scope

Để sửa quyền của key đang dùng, đăng nhập vào `/dashboard` bằng tài khoản sở hữu
key. Trong mục **Khóa API**, tìm đúng key theo tên và vài ký tự đầu rồi chọn
**Chỉnh quyền**. Chọn thêm hoặc bỏ bớt quyền, giữ lại ít nhất một quyền rồi
chọn **Lưu quyền**. Nếu Dashboard báo quyền đã thay đổi, hãy tải lại trang và
kiểm tra các quyền hiện có trước khi thử lại. Tránh sửa cùng một key trên hai
tab cùng lúc vì các lần lưu có thể ghi đè nhau trong lúc KV đồng bộ.

Bạn chỉ có thể tạo key hoặc sửa quyền khi đã đăng nhập vào Dashboard.
REST và MCP không hỗ trợ hai thao tác này.

Chuỗi key vẫn giữ nguyên nên bạn có thể dùng tiếp trong script và CI. Thay đổi
áp dụng cho **tất cả những ai đang giữ key**. Trong lúc Cloudflare đồng bộ,
quyền cũ có thể còn hiệu lực ở một số nơi trong khoảng một phút. Để kiểm tra,
dùng chính key đó gọi `GET /me` rồi xem trường `api_key_scopes`.

Khi key thiếu quyền, API trả về `403` với mã `insufficient_scope` và header
`WWW-Authenticate` nêu scope cần có. Mỗi thao tác trong
[tài liệu OpenAPI](https://multix.zuey.me/api/v1/openapi.json) ghi scope của nó
trong `security`.

| Scope | Cho phép |
|---|---|
| `account` | `/provider-keys`, `/storage` và `/api-keys`. |
| `jobs` | `/catalog`, `/model-catalog`, `/model-discovery`, `/model-reviews`, `/model-notes`, `/model-presets`, `/routes`, `/jobs` và `/events` (tiêu credit provider). |
| `skills` | `/skills` và `/skill-shares`. |
| `workflows` | `/workflows`, `/workflow-runs`, liệt kê và rút lại `/workflow-authorizations`. |
| `workflows:authorize` | `POST /workflow-authorizations`: cho một workflow của skill chi tiêu qua provider key của bạn. |
| `usage` | Đọc `/usage` (kèm số dư nhà cung cấp), `/budgets` và `/activities`, và xuất dữ liệu. |
| `usage:import` | Chỉ `POST /usage/import` (`multix history sync` dùng route này). |
| `usage:manage` | Mọi thay đổi khác dưới `/usage` và `/budgets`: ngân sách, điều chỉnh, làm mới số dư và xóa dữ liệu. |
| `library:read` | Đọc `/library`: liệt kê file và lấy liên kết để mở. Cùng với `jobs` hoặc `workflows`: dùng file của thư viện trong lượt chạy. |
| `library:write` | Các thay đổi dưới `/library`: tải lên, gắn nhãn, sắp xếp file, quét file cũ, và [sao lưu](/vi/guides/library-backups/), khôi phục. |
| `library:share` | Tạo và thu hồi [liên kết công khai](/vi/guides/media-library/#chia-sẻ-file-bằng-liên-kết-công-khai), cho phép bất kỳ ai mở file. `library:write` không bao gồm quyền này. |
| `library:purge` | Chỉ `POST /library/purge`: xem trước và thực hiện việc [xóa hẳn](/vi/guides/media-library/#xóa-hẳn-file) file trong thùng rác. `library:write` không bao gồm quyền này. |
| `library:ai` | Gửi nội dung thư viện tới nhà cung cấp AI của bạn để [mô tả file](/vi/guides/media-library/#để-ai-mô-tả-file) hoặc [tìm theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa), và gỡ những thứ đó. Đổi cài đặt cần thêm `usage:manage`. Không scope nào khác bao gồm quyền này. |

`GET /me` không cần scope nào. Key luôn có thể tự thu hồi bằng
`DELETE /api-keys/{id}`.

`workflows:authorize` không bao giờ được tick sẵn. Chỉ cấp nó cho key bạn tự
dùng, không cho key giao cho agent hay CI: có nó, một key cũng phát hành được
skill có thể tự duyệt workflow do chính nó viết. Các key tạo trước khi có scope
giữ bốn quyền `account`, `jobs`, `skills` và `workflows` cho đến khi bạn sửa.

[Các scope về sử dụng](/vi/guides/usage-and-budgets/#rest-api) cũng không được
tick sẵn. Đừng cấp `usage:manage` cho agent đang bị ngân sách giới hạn chi tiêu.

Các quyền của [thư viện media](/vi/guides/media-library/) cũng cần được chọn riêng.

## Xác thực

Gửi key dưới dạng bearer token ở mọi request, trừ `openapi.json`:

```bash
export MULTIX_API_KEY="mxk_your-key-here"   # tốt hơn: nạp từ kho secret của bạn
curl -s https://multix.zuey.me/api/v1/me \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Mỗi request kiểm tra key, rồi giới hạn tốc độ theo tài khoản, rồi danh sách
được phép đăng nhập (`MULTIX_ALLOWED_USERS`, nên xóa một tài khoản khỏi danh
sách cũng chặn luôn các API key của nó). Body của request là
JSON (`Content-Type: application/json`, tối đa 64 KiB; khoảng 11 MiB với
`PUT /skills/{skill}/draft`).

## Endpoint

Mọi path đều tương đối với `/api/v1`.

| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/openapi.json` | Tài liệu OpenAPI 3.1. Công khai, không cần key. |
| `POST` | `/bootstrap/claim` | Chỉ server tự host: nhận chủ sở hữu của server một lần bằng `Authorization: Bearer <MULTIX_BOOTSTRAP_TOKEN>` thay vì API key; trả về `account_id` của chủ sở hữu và, khi chủ sở hữu chưa có mật khẩu, một `set_password_url` dùng một lần. `404` nếu chưa bật. Xem [Nhận chủ sở hữu từ phía server](/vi/guides/self-hosted-server/#nhận-chủ-sở-hữu-từ-phía-server). |
| `GET` | `/me` | Tài khoản đang gọi (`id`, `login`, `name`) cùng `api_key_id` và `api_key_scopes` của key đang dùng. |
| `GET` | `/provider-keys` | Mọi tên provider key kèm `set` và `updated_at`. Không bao giờ trả về giá trị. |
| `PATCH` | `/provider-keys` | Đặt và xóa nhiều key cùng lúc: `{ "keys": { "NAME": "value" \| null } }`. Toàn bộ body được kiểm tra trước khi ghi bất cứ thứ gì. |
| `PUT` | `/provider-keys/{name}` | Đặt một key: `{ "value": "…" }`. |
| `DELETE` | `/provider-keys/{name}` | Xóa một key. |
| `GET` | `/storage` | Cấu hình lưu trữ đầu ra không kèm credential, hoặc `{ "configured": false }`. |
| `PUT` | `/storage` | Kiểm tra quyền truy cập bucket, rồi lưu cấu hình lưu trữ. |
| `DELETE` | `/storage` | Xóa cấu hình lưu trữ. |
| `GET` | `/catalog[?group=&task=&model=]` | Các lệnh CLI server chạy được; cùng payload và bộ lọc với `multix_catalog`. |
| `GET` | `/model-catalog[?view=&task=&provider=&family=&q=&offering=&priced=&ready=&resolution=&duration_s=&audio=&aspect_ratio=&images=&sort=]` | Offering, giá theo từng cấu hình và so sánh; cùng payload với `multix_model_catalog`. `view` mặc định là `models`; `models` và `show` thêm giá của OpenRouter khi chưa rõ giá của chính offering (`openrouter_fallback`, `price_fallback`; xem [Giá dự phòng từ OpenRouter](/vi/commands/catalog/#giá-dự-phòng-từ-openrouter)). Xem [Danh mục](/vi/commands/catalog/). `view=quotes` và `view=quote_changes` (`&kind=&feed_model=&mode=&quality=&since=&limit=&offset=`) đọc [giá từ bên thứ ba](/vi/commands/catalog/#báo-giá-từ-bên-thứ-ba), chỉ để hiển thị; trả `503` khi người vận hành đã tắt. Còn có `view=reviews` (`&use_case=&scope=&mine=&limit=&offset=`), `view=recommend` và `view=usage` (`&by=&provider=&since=`; cần scope `usage` để có dòng dữ liệu), xem [Truy cập từ xa](/vi/commands/catalog/#truy-cập-từ-xa). |
| `GET` | `/model-discovery[?view=&provider=&task=&output=&category=&q=&run=&sort=&model=&kind=&since=&limit=&offset=]` | Các model media mà fal, Atlas Cloud và WaveSpeedAI đang niêm yết, và multix có chạy được không; cùng payload với `multix_model_discovery`. `view` là `models` (mặc định), `schema` (kèm `model`), `changes` hoặc `sources`. `503` `unavailable` khi chưa từng đọc được danh sách nào. Xem [Khám phá model provider đang niêm yết](/vi/commands/catalog/#khám-phá-model-provider-đang-niêm-yết). |
| `POST` | `/model-discovery/validate` | `{"model": "<provider>:<model>", "input": {…}}`: kiểm tra input theo schema của model. Miễn phí, không khởi chạy job; `valid: false` liệt kê các lỗi. |
| `POST` | `/model-reviews` | Lưu [review team hoặc public](/vi/commands/catalog/#review-team-và-public) của bạn cho một offering (một review cho mỗi offering và use case); cùng các trường với `multix_model_review`. |
| `PATCH`, `DELETE` | `/model-reviews/{id}` | Sửa (`null` xóa một trường) hoặc xóa review của chính bạn; review của người khác trả về `404`. |
| `POST` | `/model-notes` | Thêm ghi chú use case team hoặc public (`201`). |
| `PATCH`, `DELETE` | `/model-notes/{id}` | Sửa hoặc xóa ghi chú của chính bạn. |
| `GET`, `PATCH` | `/model-presets` | Các [preset model](/vi/guides/model-presets/) của bạn và preset mặc định; `PATCH` `{ "default": "<name>" \| null }` đặt hoặc bỏ preset mặc định. |
| `GET` `PUT` `DELETE` | `/model-presets/{name}` | Một preset: đọc, tạo hoặc thay thế (`{ "models", "description"?, "default"? }`), xóa. Cùng kho lưu với `multix_presets`. |
| `GET` `POST` | `/prompts`, `/prompts/{id}` (`PATCH`, `DELETE`) | [Thư viện prompt](/vi/guides/prompt-library/): đọc cần `library:read`, ghi cần `library:write`. |
| `POST` | `/prompts/search` | [Tìm prompt theo ý nghĩa](/vi/guides/prompt-library/) (`q`, `limit` 1–50 và các bộ lọc). Gửi `q` đến nhà cung cấp AI, hoặc tìm theo từ và nêu lý do. Cần `library:ai` và `library:read`. |
| `POST` | `/jobs` | Chạy một lệnh CLI; cùng input với `multix_run`. |
| `POST` | `/decisions` | [Gemini Decisions](/vi/commands/gemini/). Dùng nội dung job, bỏ `command`. Truyền `options.questions` dưới dạng chuỗi JSON cùng `options.text` hoặc `inputs.files`. |
| `POST` | `/video/judge`, `/video/defects` | [Chấm video trong thư viện](/vi/guides/video-analysis/) bằng nội dung job, bỏ `command`. Đặt tham chiếu thư viện ở `inputs.video`. Cần `jobs`, `library:read` và `library:write`. |
| `GET` | `/library/video-qa` | Chọn cảnh đã chấm theo `op` (`rank`, `salvage` hoặc `search`). Khi tìm cần truyền `action` đã kiểm tra. |
| `GET`, `PUT` | `/library/assets/{id}/qa` | Đọc lịch sử QA hoặc gắn báo cáo `multix.qa/v1` nguyên bản. Chọn phiên bản nguồn bằng `?version=`. |
| `GET` | `/routes` | Các model portable cho [định tuyến provider](/vi/guides/provider-routing/) và cam kết của từng provider. |
| `POST` | `/routes/plan` | So sánh các route provider của đúng một request; cùng các trường với `multix_route`. Không gửi gì. Lượt chạy trước đây của bạn chỉ được tính khi key cũng có scope `usage`. |
| `POST` | `/routes/run` | Chạy request đó trên một route được duyệt; cùng các trường với `multix_route_run`. Trả lời như `POST /jobs`, thêm `plan`, `routing` và `trace_id`. |
| `GET` | `/jobs/{id}` | Trạng thái job, output, stdout và phần cuối stderr. |
| `POST` | `/jobs/{id}/cancel` | Dừng một job đang chạy. |
| `GET` | `/api-keys` | Các API key của tài khoản (`id`, `name`, `prefix`, `created_at`, `scopes`), không trả về chuỗi key. |
| `DELETE` | `/api-keys/{id}` | Thu hồi một API key. Một key có thể tự thu hồi chính nó. |
| `GET` | `/usage/summary` | [Mức sử dụng](/vi/guides/usage-and-budgets/) của một khoảng thời gian: tổng, chuỗi theo thời gian và phân tích. Bộ lọc: `from`, `to`, `tz`, `provider`, `model`, `project`, `client`, `command`, `task`, `scene`, `source`, `status`, `q`. |
| `GET` | `/usage/events`, `/usage/events/{id}` | Các lượt chạy đã ghi, mới nhất trước, và một lượt chạy kèm thời gian từng bước và điều chỉnh. |
| `POST` | `/usage/events/{id}/adjustments` | Ghi khoản hoàn tiền, chỉnh sửa hoặc số tiền trên hóa đơn của một lượt chạy. |
| `GET` | `/usage/export` | Các lượt chạy theo bộ lọc dưới dạng CSV hoặc JSON (tối đa 10.000). |
| `GET` | `/usage/runs` | Các lượt chạy ở dạng rút gọn mà `multix catalog usage --remote` đếm, mới nhất trước (`since`, `provider`, `limit` tối đa 1.000, `cursor`). |
| `POST` | `/usage/import` | Nhập lịch sử CLI; đây là dữ liệu `multix history sync` gửi. |
| `DELETE` | `/usage?confirm=delete-all-usage` | Xóa mọi bản ghi sử dụng. |
| `GET` `POST` | `/budgets` | Các ngân sách kèm chi tiêu hiện tại và dự báo; tạo ngân sách. |
| `PATCH` `DELETE` | `/budgets/{id}` | Thay đổi hoặc xóa một ngân sách. |
| `GET` | `/activities`, `/activities/verify` | Nhật ký hoạt động của tài khoản, và bước kiểm tra chuỗi mã băm. |
| `GET`, `POST` | `/usage/balances`, `/usage/balances/refresh` | Số dư gần nhất của nhà cung cấp kèm đơn vị, thời điểm đọc và chi tiêu chưa rõ nguồn; đọc lại từ nhà cung cấp. Xem [Số dư nhà cung cấp](/vi/guides/usage-and-budgets/#số-dư-nhà-cung-cấp). |
| `GET` | `/library` | Trạng thái [thư viện media](/vi/guides/media-library/): số file, job đang được thêm, file không tới được bucket. |
| `GET` | `/library/assets`, `/library/assets/{id}` | File của bạn, mới nhất trước, và một file. [Mọi bộ lọc](/vi/guides/media-library/#tìm-và-mở-file), cùng `limit` và `cursor`. |
| `GET` | `/library/assets/{id}/download` | Liên kết mới tới file (`expires_seconds`, mặc định 3600; `version` để lấy phiên bản cũ). |
| `GET` | `/library/assets/{id}/actions` | Các lệnh nhận file này, và nhận ở input nào (`task` để thu hẹp). |
| `GET` | `/library/assets/{id}/versions` | Các phiên bản, mới nhất trước. `PATCH` file với `version` để chọn bản hiện tại. |
| `GET` | `/library/assets/{id}/lineage` | Các lần chạy [đã tạo ra và đã dùng file](/vi/guides/media-library/#file-được-tạo-thế-nào), kèm các file của chúng (`version`, `depth` từ 1 đến 10). |
| `GET` | `/library/assets/{id}/uses` | Các lần chạy đã đọc file (`version`, `limit`). |
| `GET` | `/library/compare?a=&b=` | Điểm khác nhau giữa hai file hoặc phiên bản và cách chúng được tạo. |
| `GET` | `/library/runs/{id}` | Một lần chạy: prompt, cài đặt, input, output, chi phí và id của nhà cung cấp. |
| `POST` | `/library/assets/{id}/rerun-preview` | [Tạo lại file](/vi/guides/media-library/#tạo-lại-một-file) sẽ gửi gì, tốn bao nhiêu, và `problems`. Không chạy gì cả. |
| `POST` | `/library/assets/{id}/rerun` | Tạo lại thành phiên bản mới, đổi `options`, `args` hoặc `inputs`. Nhận các giới hạn như `POST /jobs`; cần `library:write`, `library:read` và `jobs`. |
| `GET` | `/library/resolve?ref=` | File và phiên bản mà một [tham chiếu](/vi/guides/media-library/#dùng-file-của-bạn-trong-lệnh) đang chỉ đến, kèm `pinned_ref`. |
| `PATCH` | `/library/assets/{id}` | Sửa một file: `name`, `description`, `favorite`, `rating`, `color`, `review`, `folder_id`, `project_id`, `alias`, `version`, `tags`, `add_tags`, `remove_tags`, `add_to_collections`, `remove_from_collections`. `null` xóa giá trị. |
| `POST` | `/library/assets/edit` | Cùng `changes` cho tối đa 100 `ids`, mỗi file một kết quả. |
| `GET` | `/library/tags` | Các thẻ đang dùng và số file của mỗi thẻ. |
| `GET` `POST` | `/library/folders` | Các thư mục của bạn; tạo thư mục (`name`, `parent_id`). |
| `PATCH` `DELETE` | `/library/folders/{id}` | Đổi tên hoặc chuyển thư mục (`parent_id`, `null` là cấp cao nhất); xóa thư mục. File và thư mục con chuyển lên một cấp. |
| `GET` `POST` | `/library/projects` | Các dự án của bạn; tạo dự án (`name`). |
| `PATCH` `DELETE` | `/library/projects/{id}` | Đổi tên dự án; xóa dự án. File vẫn được giữ. |
| `GET` `POST` | `/library/collections` | Các [bộ sưu tập](/vi/guides/media-library/#bộ-sưu-tập) của bạn; tạo bộ sưu tập (`name`, thêm `filter` để tạo loại thông minh). |
| `GET` `PATCH` `DELETE` | `/library/collections/{id}` | Một bộ sưu tập với số file và các bộ lọc cũ; đổi `name` hoặc `filter`; xóa bộ sưu tập. File vẫn được giữ. |
| `GET` `POST` | `/library/shares` | Các [liên kết công khai](/vi/guides/media-library/#chia-sẻ-file-bằng-liên-kết-công-khai) của bạn; tạo một liên kết (`id` hoặc `collection_id`, `title`, `password`, `expires_in_seconds`, `pinned`). `url` chỉ có trong câu trả lời này. Tạo liên kết cần `library:share`. |
| `GET` `DELETE` | `/library/shares/{id}` | Một liên kết công khai; thu hồi nó (cần `library:share`). |
| `GET` `POST` | `/library/trash` | [Thùng rác](/vi/guides/media-library/#thùng-rác-và-dọn-dẹp), mới nhất trước (`limit`, `cursor`); chuyển `ids` vào đó. `dry_run: true` chỉ trả về những gì đang dùng tới chúng. |
| `POST` | `/library/trash/restore` | Khôi phục `ids`, mỗi file giữ id cũ. |
| `GET` | `/library/policies` | [Quy tắc](/vi/guides/media-library/#quy-tắc) của mọi dự án và quy tắc mặc định. |
| `PUT` `DELETE` | `/library/policies/{scope}` | Đổi `trash_days` hoặc `draft_days` (`null` = không bao giờ) của một id dự án hoặc `default`; đặt lại. |
| `POST` | `/library/cleanup` | Những file mà quy tắc coi là bản nháp, kèm `plan`; gửi `plan` đó để chuyển chúng vào thùng rác. |
| `GET` | `/library/duplicates` | Các file cùng nội dung, nhóm tốn chỗ nhất trước (`page`). |
| `GET` `POST` | `/library/check` | Các file mà bucket không còn; bắt đầu so sánh thư viện với bucket. |
| `POST` | `/library/purge` | [Xóa hẳn tối đa 20 `ids` trong thùng rác](/vi/guides/media-library/#xóa-hẳn-file). Không có `plan` của bản xem trước thì không xóa gì. `skip_wait: true` cho file chưa tới `kept_until`. Cần `library:purge`. |
| `POST` | `/library/uploads` | Báo trước một file (`name`, `bytes`, và tùy chọn `sha256`, `mime`, `project`). Gửi file bằng liên kết `PUT` trong `send`; nếu thư viện đã có file với `sha256` đó, `state` là `done` ngay. |
| `GET` `POST` | `/library/uploads/{id}` | Trạng thái của một lần tải lên; một liên kết mới để tiếp tục. |
| `POST` | `/library/uploads/{id}/finish` | Kiểm tra file trong bucket rồi thêm vào thư viện. Lặp lại không sao. |
| `GET` `POST` | `/library/backfill` | Tiến độ lần quét file cũ gần nhất; bắt đầu hoặc chạy tiếp (`{ "dry_run"?, "directories"? }`). |
| `GET` | `/library/costs` | [Chi phí của file](/vi/guides/media-library/#file-của-bạn-tốn-bao-nhiêu) trong một khoảng thời gian: `by` (`project`, `asset`, `media_type`, `provider`, `model`), `from`, `to`, `project`, `limit`. Cần `library:read` và `usage`. |
| `GET` | `/library/assets/{id}/costs` | Tạo một file tốn bao nhiêu, và tách riêng các file nguồn tốn bao nhiêu (`version`). |
| `GET` | `/library/costs/unused` | Các file [không có lần dùng nào được ghi](/vi/guides/media-library/#tìm-file-không-ai-dùng) trong `days` ngày (mặc định 30), và số file không xác định được. |
| `GET` `POST` | `/library/cost-alerts` | Các [cảnh báo](/vi/guides/media-library/#nhận-báo-khi-vượt-mức) và tình trạng của chúng (cần thêm `usage`); tạo cảnh báo (`name`, `metric`, `threshold`, `days`, `project_id`). |
| `PATCH` `DELETE` | `/library/cost-alerts/{id}` | Sửa một cảnh báo; xóa cảnh báo. |
| `PUT` | `/library/storage-rate` | Giá mỗi GB mỗi tháng trong bucket đang kết nối (`usd_per_gb_month`; `null` là giá niêm yết). |
| `GET` `PATCH` | `/library/ai` | [Mô tả bằng AI](/vi/guides/media-library/#để-ai-mô-tả-file): cài đặt, ngân sách còn lại trong tháng, các model và job; đổi cài đặt (`enabled`, `semantic_search`, `embedding_model`, `provider`, `model`, `content`, `language`, `monthly_budget_usd`, `batch_size`, `exclude_projects`; cần `library:ai` và `usage:manage`). |
| `POST` | `/library/ai/preview` | Job sẽ gửi gì và tốn bao nhiêu (`work`: `describe` hoặc `embed`, `ids` hoặc bộ lọc, `limit`, `again`), và `blocked_by`. Miễn phí, không gửi gì. |
| `POST` | `/library/ai/jobs` | Bắt đầu job đó; `max_usd` là số tiền cao nhất job được tốn. Cần `library:ai`. |
| `GET` | `/library/ai/jobs/{id}` | Một job và các file chưa xong của nó. |
| `POST` | `/library/ai/jobs/{id}/{action}` | `pause`, `resume`, `cancel` hoặc `retry` job. Cần `library:ai`. |
| `DELETE` | `/library/ai/results` | Gỡ mọi mô tả và thẻ do model viết, cùng phần đã chuẩn bị để tìm theo ý nghĩa. Cần `library:ai`. |
| `POST` | `/library/search` | [Tìm theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa) (`q`, `limit` 1–50, và các bộ lọc của danh sách file). Gửi `q` tới nhà cung cấp AI của bạn. Khi không làm được, nó tìm theo từ và `fallback.reason` cho biết lý do. Cần `library:ai`. |
| `GET` | `/library/assets/{id}/similar` | File giống file này (`similar`, là phỏng đoán) và file có nội dung giống hệt (`copies`). Miễn phí, không gửi gì. |
| `POST` | `/library/recovery-key` | Tạo [khóa mã hóa bản sao lưu](/vi/guides/library-backups/#tạo-khóa-khôi-phục), chỉ hiện một lần; hoặc nhập khóa có sẵn (`recovery_key`, `replace`). |
| `GET` `POST` | `/library/backups` | Các [bản sao lưu](/vi/guides/library-backups/) và tuổi của bản mới nhất; tạo một bản (`project_id` cho một dự án). |
| `DELETE` | `/library/backups/{id}` | Xóa một bản sao lưu. Không xóa file media nào. |
| `GET` | `/library/backups/{id}/download`, `/library/backups/{id}/files` | Liên kết tới các file đã mã hóa; liên kết tới các file media liên quan (`cursor`). |
| `POST` | `/library/backups/{id}/upload` | Liên kết để gửi các file của bản sao lưu bạn giữ ở nơi khác (`files` với `name`, `bytes`, `sha256`). |
| `GET` `POST` | `/library/restores` | Các lần khôi phục gần đây; [khôi phục một bản sao lưu](/vi/guides/library-backups/#khôi-phục) (`backup_id`, `recovery_key`, `storage_map`, `path`, `preview`). |
| `GET` | `/library/restores/{id}` | Những gì đã khôi phục, file nào đã có, và mất bao lâu. |
| `GET` | `/library/restores/{id}/missing` | Các file bucket còn thiếu, kèm liên kết để gửi (`cursor`; cần `library:write`). |
| `POST` | `/library/restores/{id}/check` | Tìm lại các file còn thiếu. |
| `GET` | `/events` | Danh mục sự kiện: tên, mô tả và JSON Schema của `data` cho từng sự kiện. |
| `GET` | `/events/subscriptions` | Các subscription webhook của tài khoản, cả đang hoạt động lẫn không. Không bao giờ liệt kê secret. |
| `POST` | `/events/subscriptions` | Đăng ký một callback URL nhận sự kiện job; trả về secret ký một lần duy nhất. |
| `GET` | `/events/subscriptions/{id}` | Một subscription. |
| `DELETE` | `/events/subscriptions/{id}` | Thu hồi một subscription. |
| `GET` | `/events/dead-letters` | Các lần gửi đã bị bỏ cuộc (ID, lý do, số lần thử; không kèm payload). |
| `GET` | `/events/audit` | Nhật ký audit của subscription: tạo, thu hồi, vô hiệu hóa, hết hạn. |
| `GET` | `/skills` | Skill của bạn (đang phục vụ hay không), các bản nháp, và các skill nhóm được chia sẻ mà bạn đã thêm. |
| `GET` `PATCH` `DELETE` | `/skills/{skill}` | Một skill kèm revision đang phục vụ, bản nháp và các quyền đã cấp; đổi visibility, tag hoặc capability; xóa skill. |
| `GET` `PUT` `DELETE` | `/skills/{skill}/draft` | Bản nháp: đọc, tạo hoặc cập nhật, hủy (`?expected_digest=`). |
| `GET` | `/skills/{skill}/files?path=[&revision=]` | Một file của bản nháp, hoặc của một revision đã lưu. |
| `POST` | `/skills/{skill}/publish` | Xuất bản bản nháp thành revision tiếp theo (`201`). |
| `GET` | `/skills/{skill}/revisions` | Các revision đã lưu và revision đang phục vụ. |
| `GET` `DELETE` | `/skills/{skill}/revisions/{revision}` | Một revision kèm các file; xóa nó (trừ revision đang phục vụ). |
| `POST` | `/skills/{skill}/current` | Phục vụ một revision khác: `{ "revision": n }` (quay lui hoặc tiến lên). |
| `POST` | `/skills/{skill}/unpublish` | Ngừng phục vụ skill; các revision vẫn được giữ. |
| `GET` | `/skills/{skill}/grants` | Các tài khoản được chia sẻ một skill nhóm. |
| `PUT` `DELETE` | `/skills/{skill}/grants/{account}` | Chia sẻ một skill nhóm với một tài khoản, hoặc thu hồi. |
| `GET` `POST` | `/skill-shares` | Các skill nhóm được chia sẻ mà bạn đã thêm; thêm một skill: `{ "uri": "skill://team/<owner>/<skill>/SKILL.md" }` (`201`). |
| `DELETE` | `/skill-shares/{owner}/{skill}` | Ngừng liệt kê một skill được chia sẻ. |
| `GET` | `/workflows?uri=` | [Workflow](#workflow) của một skill: các bước, input, revision và digest, và bạn đã cấp quyền cho nó chưa. |
| `GET` `POST` | `/workflow-authorizations` | Các quyền chạy workflow của bạn; cấp quyền: `{ "uri", "revision", "digest", "max_cost_usd"?, "cost_policy"? }` (`201`). |
| `DELETE` | `/workflow-authorizations/{owner}/{skill}` | Thu hồi một quyền (`{owner}` là id tài khoản của chính bạn với skill riêng tư). |
| `POST` | `/workflows/plan` | Chạy thử: `{ "uri", "inputs"?, "max_cost_usd"?, "cost_policy"? }` trả về từng bước kèm giá, và liệu lần chạy có bắt đầu được không. |
| `GET` `POST` | `/workflow-runs` | Các lần chạy và các quyền của bạn; bắt đầu một lần chạy: `{ "uri", "inputs"?, "idempotency_key"?, "reuse"? }` (`201`, hoặc `200` kèm `replayed: true` khi key được gửi lại). |
| `GET` | `/workflow-runs/{id}` | Đọc một lần chạy; việc đọc làm nó tiến lên. |
| `GET` | `/workflow-runs/{id}/record` | Những gì lần chạy đã làm, để lưu lại: digest, model, hash, biên nhận và chi phí. |
| `POST` | `/workflow-runs/{id}/cancel` | Dừng một lần chạy và các job của nó. |

Tên provider key là tên biến môi trường mà CLI đọc (ví dụ `GEMINI_API_KEY`),
cùng các tên của Cloudflare Workers AI; `GET /provider-keys` liệt kê tất cả.
Giá trị phải gồm 1–1024 ký tự in được, không có khoảng trắng.

## Provider key

Đặt một key, lấy giá trị từ biến môi trường để nó không nằm trong lịch sử
shell. Body được gửi qua stdin (`--data @-`) nên giá trị cũng không hiện trong
danh sách tiến trình:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/provider-keys/GEMINI_API_KEY \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"value": "$GEMINI_API_KEY"}
JSON
```

Đặt và xóa nhiều key trong một request (`null` xóa key). Response chỉ liệt kê
tên: `{ "saved": [...], "removed": [...] }`.

```bash
curl -s -X PATCH https://multix.zuey.me/api/v1/provider-keys \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"keys": {"GEMINI_API_KEY": "$GEMINI_API_KEY", "OPENAI_API_KEY": "$OPENAI_API_KEY", "FAL_KEY": null}}
JSON
```

Một tên không hợp lệ khiến cả request bị từ chối với `400`, nên không có
trường hợp chỉ lưu được một phần.

### Đồng bộ key từ file `.env` cục bộ

Script Node.js này (Node 20+, không cần thư viện) hỏi server những tên nào được
chấp nhận, lấy các tên đó từ một file `.env` cục bộ, rồi gửi tất cả trong một
request `PATCH`. Script chỉ in tên key, không bao giờ in giá trị. Lưu thành
`sync-multix-keys.mjs`:

```js
// Usage: MULTIX_API_KEY=… node sync-multix-keys.mjs [path/to/.env]
import { readFileSync } from "node:fs";

const base = process.env.MULTIX_API_URL ?? "https://multix.zuey.me/api/v1";
const headers = {
  authorization: `Bearer ${process.env.MULTIX_API_KEY}`,
  "content-type": "application/json",
};

// Names the server accepts.
const listed = await fetch(`${base}/provider-keys`, { headers });
if (!listed.ok) throw new Error(`GET /provider-keys: HTTP ${listed.status}`);
const accepted = new Set((await listed.json()).keys.map((k) => k.name));

// KEY=value lines; comments, blank lines and unknown names are skipped.
const keys = {};
for (const line of readFileSync(process.argv[2] ?? ".env", "utf8").split(/\r?\n/)) {
  const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if (!m || !accepted.has(m[1])) continue;
  const raw = m[2].trim();
  // Quoted values are kept as written; unquoted ones lose a trailing " # comment".
  const value = /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "");
  if (value) keys[m[1]] = value;
}
if (Object.keys(keys).length === 0) throw new Error("No provider keys found in the .env file");

const res = await fetch(`${base}/provider-keys`, {
  method: "PATCH",
  headers,
  body: JSON.stringify({ keys }),
});
const body = await res.json();
if (!res.ok) throw new Error(`PATCH /provider-keys: ${body.error?.code}: ${body.error?.message}`);
console.log(`saved: ${body.saved.join(", ")}`);
```

Chạy bằng `node sync-multix-keys.mjs ~/.multix/.env` hoặc đường dẫn `.env`
khác. Script không bao giờ xóa key: tên không có trong file được giữ nguyên.

## Lưu trữ đầu ra

`PUT /storage` nhận cùng các trường với thẻ **Lưu trữ đầu ra** trong dashboard
(xem [Lưu trữ đầu ra](/vi/guides/mcp-server/#lưu-trữ-đầu-ra)). Truyền đúng một
trong hai: `account_id` (Cloudflare R2) hoặc `endpoint` (bất kỳ dịch vụ tương
thích S3 nào). Trước khi lưu, server kiểm tra host của endpoint chỉ phân giải ra
địa chỉ công khai, rồi liệt kê bucket, upload một object thử rỗng và xóa nó;
nếu bước nào thất bại thì không có gì được lưu và response là
`422 storage_check_failed`, kèm tên bước thất bại (`endpoint-not-public` khi
endpoint phân giải ra địa chỉ private).

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/storage \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"account_id": "$R2_ACCOUNT_ID", "access_key_id": "$R2_ACCESS_KEY_ID", "secret_access_key": "$R2_SECRET_ACCESS_KEY",
 "bucket": "my-multix-outputs", "public_base_url": "https://files.example.com", "prefix": "agents/outputs"}
JSON
```

Với dịch vụ tương thích S3 khác, thay `account_id` bằng `endpoint`:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/storage \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"endpoint": "https://s3.eu-west-1.amazonaws.com", "region": "eu-west-1", "addressing": "virtual",
 "access_key_id": "$AWS_ACCESS_KEY_ID", "secret_access_key": "$AWS_SECRET_ACCESS_KEY",
 "bucket": "my-multix-outputs", "link_expiry_seconds": 86400}
JSON
```

| Trường | Ghi chú |
|---|---|
| `account_id` | Cloudflare account ID (32 ký tự hex). Không dùng cùng `endpoint`. |
| `endpoint` | Origin `https://` của dịch vụ tương thích S3: tên miền công khai, không có path, query, credential hay port. Không dùng cùng `account_id`. |
| `region` | Region ký SigV4 cho `endpoint` (mặc định `us-east-1`). R2 chỉ nhận `auto`. |
| `addressing` | `path` (mặc định, `https://host/bucket/key`) hoặc `virtual` (`https://bucket.host/key`). R2 chỉ nhận `path`; tên bucket có dấu chấm cần `path`. |
| `access_key_id`, `secret_access_key`, `bucket` | Bắt buộc. |
| `public_base_url` | URL `https://` tùy chọn phục vụ bucket; khi có, output nhận URL công khai thay vì liên kết presigned. |
| `prefix` | Thư mục tùy chọn cho output của job (mặc định `multix`): chữ, số, `.`, `_`, `-` và `/`, tối đa 256 ký tự, không có đoạn `.` hay `..`. |
| `link_expiry_seconds` | Thời hạn liên kết presigned tùy chọn, 60 đến 604800 (mặc định). Bị cắt xuống `MULTIX_OUTPUT_LINK_MAX_SECONDS` của server. |

`PUT` thay toàn bộ cấu hình, nên bỏ `prefix` sẽ đặt lại thư mục về `multix`
(các trường tùy chọn khác cũng vậy). Response, giống `GET /storage`, trả về
`provider` (`r2` hoặc `s3`), `account_id`, `endpoint`, `region`, `addressing`,
`bucket`, `public_base_url`, `prefix` và `link_expiry_seconds` (thời hạn đang
có hiệu lực), và không bao giờ chứa access key. multix không bao giờ xóa file
đầu ra; để file tự hết hạn, thêm lifecycle rule cho bucket (xem
[Thời hạn liên kết và lưu giữ](/vi/guides/mcp-server/#thời-hạn-liên-kết-và-lưu-giữ)).

## Chạy job và theo dõi

`POST /jobs` nhận input của `multix_run` (`command`, `options`, `args`,
`inputs`, `wait_seconds`, `max_cost_usd`, `cost_policy`, `preset`, `estimate`).
Đặt `estimate: true` để xem giá mà chưa chạy job. Xem thêm
[Chạy lệnh CLI](/vi/guides/mcp-server/#chạy-lệnh-cli). Khi không có
`options.model`, lệnh nhận `--model` dùng [preset model](/vi/guides/model-presets/)
mặc định của bạn, hoặc preset mà `preset` chỉ định (`"none"` để không dùng
preset); khi đó phản hồi có trường `preset`. Dùng
`GET /catalog?group=gemini` để xem các option của một lệnh và option nào nhận
file, `GET /catalog?task=speech` để tìm các lệnh và model đã xác minh cho một
task, và `GET /catalog?model=<id>` để xem input của một model đã xác minh.

Input cũng có thể là một file trong [thư viện media](/vi/guides/media-library/#dùng-file-của-bạn-trong-lệnh)
của bạn, như `multix://media/med_…` hoặc `@project/alias`; khi đó phản hồi liệt kê
các file đã dùng trong `media_inputs`.

`"reuse": true` trả lại [kết quả đã lưu của một lần chạy trước giống hệt](/vi/guides/media-library/#dùng-lại-kết-quả-thay-vì-trả-tiền-lần-nữa)
thay vì trả tiền lần nữa, nếu có. Để gửi lại một yêu cầu an toàn sau khi mất kết nối,
gửi header `Idempotency-Key` (hoặc `idempotency_key`, tối đa 200 ký tự ASCII nhìn thấy
được): lần gửi lại nhận về job mà yêu cầu đầu đã khởi chạy, kèm `replayed: true`. Key
được giữ ít nhất 7 ngày.

```bash
curl -s -X POST https://multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "command": "gemini analyze",
    "options": { "prompt": "Summarise this clip in three bullet points" },
    "inputs": { "files": "https://cdn.example.com/clip.mp4" },
    "wait_seconds": 40
  }'
```

Body có cùng dạng với kết quả của `multix_run` (`job_id`, `status`, `outputs`,
`stdout`, `stderr_tail`, `exit_code`, và `note` khi chưa cấu hình lưu trữ đầu ra). Mã HTTP
cho biết có cần theo dõi tiếp hay không:

- `200`: job đã kết thúc (`succeeded`, `failed`, `timed_out` hoặc `canceled`).
- `202`: job vẫn `starting` hoặc `running`; `next.path` là URL cần gọi lại, ví dụ
  `/api/v1/jobs/<job_id>`.

Gọi lại mỗi 10–30 giây cho đến khi mã trạng thái không còn là `202`:

```bash
JOB_ID="<job_id from the response>"
while [ "$(curl -s -o job.json -w '%{http_code}' \
  https://multix.zuey.me/api/v1/jobs/$JOB_ID \
  -H "Authorization: Bearer $MULTIX_API_KEY")" = "202" ]; do
  sleep 15
done
cat job.json   # outputs[].url chứa các file trong bucket của bạn
```

Dừng job đang chạy bằng `POST /jobs/{id}/cancel`. Chỉ tài khoản đã bắt đầu job
mới đọc hoặc hủy được nó; tài khoản khác nhận `404`.

## Webhook sự kiện job

Thay vì polling, hãy đăng ký một endpoint https nhận sự kiện job. Khi job kết
thúc, server POST một sự kiện JSON có chữ ký tới mọi subscription phù hợp của
tài khoản đã khởi chạy job. Polling `GET /jobs/{id}` (hoặc `multix_job_status`
qua MCP) vẫn hoạt động và là phương án dự phòng khi một lần gửi bị trễ hoặc
thất lạc.

### Sự kiện

| Sự kiện | Khi nào |
|---|---|
| `multix.job.completed` | Job kết thúc và CLI thoát thành công. |
| `multix.job.failed` | Job kết thúc với lỗi (CLI lỗi, mất container, không khởi động được). |
| `multix.job.canceled` | Job bị chủ sở hữu hủy. |
| `multix.job.timed_out` | Job không xong trong giới hạn thời gian của server. |
| `multix.asset.ready` | Một file output của job thành công đã được lưu vào bucket đầu ra của tài khoản (mỗi file đã lưu một sự kiện, tối đa 20 mỗi job). |

`GET /events` trả về cùng danh sách này kèm JSON Schema của `data` cho từng sự
kiện; endpoint đó và `worker/src/events/event-catalog.ts` là nguồn chuẩn cho
các trường của payload.

Mọi sự kiện có cùng một envelope:

```json
{
  "id": "evt_<job_id>_succeeded",
  "name": "multix.job.completed",
  "schema_version": 1,
  "occurred_at": "2026-01-01T12:00:00.000Z",
  "resource": { "type": "job", "id": "<job_id>" },
  "data": {
    "job_id": "<job_id>",
    "status": "succeeded",
    "command": "gemini generate",
    "provider": "gemini",
    "created_at": "2026-01-01T11:59:20.000Z",
    "finished_at": "2026-01-01T12:00:00.000Z",
    "exit_code": 0,
    "outputs": [{ "name": "image-1.png", "bytes": 482113, "stored": true }]
  }
}
```

`multix.asset.ready` mang `job_id`, `command`, `provider`, vị trí `index` của
file trong `outputs`, `name` và `bytes` của file. Payload chỉ chứa ID và trạng
thái cuối: không bao giờ có prompt, output của CLI, nội dung lỗi, key hay URL
(URL output thường là URL presigned). Hãy đọc những thứ đó bằng
`GET /jobs/{id}` hoặc `multix_job_status` khi nhận được sự kiện.

### Đăng ký

`POST /events/subscriptions` nhận:

- `callback_url` (bắt buộc): URL `https://` công khai theo tên host, dùng cổng
  mặc định, không trỏ về chính server multix. Mọi địa chỉ mà tên đó phân giải
  ra (kiểm tra qua DNS over HTTPS) phải là địa chỉ công khai: tên phân giải ra
  địa chỉ private, loopback, link-local, CGNAT hay địa chỉ dành riêng khác,
  hoặc không phân giải được, sẽ nhận `400`. Nếu lúc đó không kiểm tra được tên,
  server trả `503 unavailable` kèm `Retry-After`.
- `events` (tùy chọn): tên các sự kiện muốn nhận; mặc định là tất cả.
- `ttl_seconds` (tùy chọn): thời gian sống của subscription, từ 3600 (1 giờ)
  đến 7776000 (90 ngày); mặc định 2592000 (30 ngày). Không gia hạn được: hãy
  tạo subscription mới trước khi subscription cũ hết hạn.
- `description` (tùy chọn): tối đa 200 ký tự.

```bash
curl -s -X POST https://multix.zuey.me/api/v1/events/subscriptions \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "callback_url": "https://hooks.example.com/multix",
    "events": ["multix.job.completed", "multix.job.failed"],
    "description": "CI notifier"
  }'
```

Response `201` gồm `subscription` (`id`, `status`, `expires_at` và các bộ đếm
lần gửi), `secret` (`whsec_…`) và `signing`, phần tóm tắt cơ chế ký bên dưới.
Secret chỉ hiển thị **một lần**: lưu ngay vào kho secret của bạn. Nếu làm mất,
hãy thu hồi subscription bằng `DELETE /events/subscriptions/{id}` rồi tạo cái
khác. Mỗi tài khoản có tối đa **10** subscription đang hoạt động; tạo thêm sẽ
nhận `409 limit_reached`. Subscription do client MCP tạo qua
[MCP Events](/vi/guides/mcp-server/) tính chung vào giới hạn này và cũng được
liệt kê, có `"source": "mcp"` và `job_id` khi chỉ theo dõi một job (chỉ sự
kiện của job đó được gửi tới chúng).

### Xác minh chữ ký

Các lần gửi tuân theo [Standard Webhooks](https://www.standardwebhooks.com).
Mỗi request mang:

- `webhook-id`: `id` của sự kiện;
- `webhook-timestamp`: thời điểm gửi lần thử này, tính bằng giây Unix;
- `webhook-signature`: `v1,<base64 của HMAC-SHA256 trên "<webhook-id>.<webhook-timestamp>.<raw body>">`.

Khóa HMAC là phần sau `whsec_` của secret, giải mã base64. Hãy từ chối lần gửi
có chữ ký không khớp hoặc timestamp lệch quá 5 phút so với đồng hồ của bạn, và
tính HMAC trên raw body đúng như khi nhận, trước khi parse. Thư viện Standard
Webhooks nào cũng dùng được; với Node.js thuần:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 5 * 60;

// headers: header của request (tên viết thường); rawBody: body đúng như khi nhận, trước JSON.parse.
export function verifyMultixWebhook(secret, headers, rawBody) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  if (!id || !/^\d+$/.test(timestamp ?? "")) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  const expected = Buffer.from(`v1,${mac}`);
  return (headers["webhook-signature"] ?? "").split(" ").some((candidate) => {
    const given = Buffer.from(candidate);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

### Cơ chế gửi

- **Ít nhất một lần.** Cùng một sự kiện có thể đến nhiều lần, ví dụ khi câu
  trả lời của bạn bị mất và lần gửi được thử lại. Hãy khử trùng lặp theo
  `webhook-id`: đó là `id` của sự kiện, giống nhau ở mọi lần thử.
- **Thành công** là bất kỳ câu trả lời `2xx` nào trong vòng 10 giây. Hãy trả
  lời nhanh rồi xử lý sau.
- **Thử lại.** Hết thời gian chờ, lỗi mạng, `408`, `429` hoặc `5xx` được thử
  lại với độ trễ tăng dần 30 giây, 2 phút, 10 phút, 30 phút, 1 giờ, 3 giờ,
  6 giờ và 12 giờ (tổng cộng khoảng một ngày; lịch này là
  `RETRY_DELAYS_SECONDS` trong `worker/src/events/event-hub.ts`). Header
  `Retry-After` tính bằng giây có thể kéo dài một lần chờ, tối đa 1 giờ. Sau
  lần thử cuối, sự kiện được chuyển vào dead letter.
- **Kiểm tra lại địa chỉ.** Ngay trước mỗi lần thử, host của callback được
  phân giải lại. Nếu giờ nó phân giải ra địa chỉ không công khai (ví dụ sau DNS
  rebinding) hoặc không phân giải được, server không gửi gì và lần thử được
  thử lại như lỗi mạng, với lý do `endpoint address not public` hoặc
  `endpoint host could not be resolved`. Nếu chính bước tra DNS của server bị
  lỗi, lần thử được thử lại sau mà không tính vào giới hạn số lần thử
  (`callback address check unavailable`).
- **Không thử lại** với mọi câu trả lời khác: redirect (`3xx`, không bao giờ
  được theo) hoặc `4xx` khác đưa sự kiện vào dead letter ngay.
- **Vô hiệu hóa.** Câu trả lời `410 Gone` vô hiệu hóa subscription, 5 dead
  letter liên tiếp cũng vậy. Subscription bị vô hiệu hóa hoặc hết hạn vẫn được
  liệt kê kèm `status` và `status_reason`, nhưng không nhận gì nữa; hãy tạo
  subscription mới.

`GET /events/dead-letters` liệt kê các sự kiện đã bị bỏ cuộc, còn
`GET /events/audit` cho biết khi nào subscription được tạo, thu hồi, vô hiệu
hóa hoặc hết hạn. Để bắt kịp sau sự cố, hãy đọc các job có tên ở đó bằng
`GET /jobs/{id}`.

## Skill

Các route `/skills` và `/skill-shares` là dạng REST của
`multix_skills_manage`, với cùng cách kiểm tra, xung đột và giới hạn;
[hướng dẫn MCP](/vi/guides/mcp-server/#tự-tạo-skill-của-bạn) giải thích bản
nháp, revision, `expected_digest` / `expected_revision` và chia sẻ trong nhóm.
Mọi thao tác ghi đều vào skill của chính tài khoản đang gọi, và không route nào
chạy skill. Qua REST, "không có bản nháp" và "không có revision nào được phục
vụ" là `null`.

`PUT /skills/{skill}/draft` nhận tối đa 8 MiB file sau khi giải mã mỗi
request, nên hãy dùng nó thay cho MCP (64 KiB mỗi request) với file lớn:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/skills/brand-voice/draft \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"files":[{"path":"SKILL.md","text":"---\nname: brand-voice\ndescription: Write in our brand voice\n---\n\nUse short sentences."}]}'
curl -s -X POST https://multix.zuey.me/api/v1/skills/brand-voice/publish \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

### Workflow

Các route `/workflows`, `/workflow-authorizations` và `/workflow-runs` chạy
`multix.workflow.json` của một skill bằng cùng đoạn code với `multix_workflow`;
[hướng dẫn MCP](/vi/guides/mcp-server/#workflow-của-skill) giải thích manifest
và các quy tắc, còn [hướng dẫn Workflow](/vi/guides/workflows/) giải thích đồ thị. Chỉ cấp quyền được qua REST, bằng key có
[scope `workflows:authorize`](#scope): xem lại workflow, rồi cấp quyền
cho đúng `revision` và `digest` mà `GET /workflows` trả về (giá trị khác trả về
`409`). Revision mới cần được cấp quyền lại.

```bash
URI="skill://private/studio/SKILL.md"
curl -s -G https://multix.zuey.me/api/v1/workflows --data-urlencode "uri=$URI" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
curl -s -X POST https://multix.zuey.me/api/v1/workflow-authorizations \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"uri":"'"$URI"'","revision":1,"digest":"sha256:…","max_cost_usd":2}'
curl -s -X POST https://multix.zuey.me/api/v1/workflow-runs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: bicycle-1" \
  -d '{"uri":"'"$URI"'","inputs":{"subject":"a red bicycle"}}'
```

`POST /workflows/plan` với cùng `uri` và `inputs` cho xem giá trước và không khởi
động gì. Hãy gửi `idempotency_key` trong body, hoặc header `Idempotency-Key`, mỗi
khi bắt đầu: gửi lại sẽ trả về đúng lần chạy đó thay vì một lần trả phí thứ hai.

Poll `GET /workflow-runs/{id}` đến khi `status` là `succeeded`, `failed` hoặc
`canceled`: mỗi lần đọc thu output của các bước đã xong và khởi động các bước
đang chờ chúng. Mỗi bước chạy như một job bình thường với cùng giới hạn và cách kiểm tra
như `POST /jobs`.

## Lỗi

Lỗi là JSON có `code` cố định và thông báo không bao giờ chứa giá trị đã gửi:

```json
{ "error": { "code": "bad_request", "message": "keys is empty" } }
```

| Mã HTTP | `code` | Khi nào |
|---|---|---|
| `400` | `bad_request` | JSON, trường hoặc giá trị không hợp lệ, tên provider key không hợp lệ, hoặc lệnh, option hay input mà `multix_run` sẽ từ chối. Khi bị từ chối vì ngân sách, lỗi có thêm `error.reason`: `BUDGET_REQUIRED`, `BUDGET_UNPROVEN` hoặc `BUDGET_EXCEEDED` ([ý nghĩa](/vi/guides/mcp-server/)). |
| `401` | `unauthorized` | Thiếu API key, sai định dạng, không tồn tại hoặc đã bị thu hồi. |
| `402` | `budget_exceeded` | `POST /jobs` bị từ chối trước khi chạy: một [ngân sách](/vi/guides/usage-and-budgets/#ngân-sách) ở chế độ chặn sẽ bị vượt, hoặc không định giá được job. |
| `403` | `forbidden` | Tài khoản không còn trong danh sách được phép đăng nhập, hoặc lần chạy workflow không có quyền khớp. |
| `403` | `insufficient_scope` | API key thiếu [scope](#scope) mà route cần (nêu trong `WWW-Authenticate`). |
| `404` | `not_found` | Path, job, API key, subscription sự kiện, skill, bản nháp, revision, file, workflow, lần chạy workflow hoặc file trong thư viện không tồn tại, hoặc thuộc tài khoản khác. |
| `405` | `method_not_allowed` | Sai method; header `Allow` liệt kê các method được chấp nhận. |
| `413` | `payload_too_large` | Body lớn hơn 64 KiB (khoảng 11 MiB với `PUT /skills/{skill}/draft`). |
| `415` | `unsupported_media_type` | Body không gửi dưới dạng `application/json`. |
| `409` | `limit_reached` | Tài khoản đã có 10 subscription sự kiện đang hoạt động. |
| `404` | `folder_not_found`, `project_not_found`, `collection_not_found`, `alert_not_found` | Không có thư mục, dự án, bộ sưu tập hay cảnh báo chi phí này trong thư viện media, hoặc của tài khoản khác. |
| `409` | `conflict` | Digest bản nháp hoặc revision đang phục vụ của skill khác với `expected_digest` hoặc `expected_revision` đã gửi, quyền workflow nêu revision hay digest mà skill không phục vụ, hoặc idempotency key đã dùng cho một lần chạy workflow khác. |
| `409` | `name_taken` | Một thư mục khác ở cùng chỗ, dự án hay bộ sưu tập khác trong thư viện media đã có tên này. |
| `409` | `folder_cycle` | Không thể chuyển thư mục vào chính nó hoặc thư mục con của nó. |
| `409` | `wrong_collection_kind` | Không thể tự thêm file vào bộ sưu tập thông minh, và chỉ bộ sưu tập thông minh có bộ lọc. |
| `409` | `limit_reached`, `too_many_tags` | Thư viện media đã có 500 thư mục, dự án hoặc bộ sưu tập, hoặc 50 cảnh báo chi phí, hoặc file sẽ có quá 30 thẻ. |
| `409` | `storage_not_configured` | [Thư viện media](/vi/guides/media-library/) cần nơi lưu đầu ra nhưng chưa cấu hình. |
| `409` | `storage_disconnected` | File trong thư viện nằm ở bucket không còn là bucket đang kết nối. |
| `409` | `rerun_blocked` | Còn [vấn đề trong bản xem trước](/vi/guides/media-library/#tạo-lại-một-file) chưa xử lý. Không có gì được chạy. |
| `409` | `ai_off`, `ai_search_off`, `ai_key_missing`, `ai_price_unknown`, `ai_over_limit`, `ai_nothing_to_do`, `ai_job_finished` | [Mô tả bằng AI](/vi/guides/media-library/#để-ai-mô-tả-file) hoặc [tìm theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa) đang tắt hoặc cho phép ít hơn job cần, chưa lưu key, không ai biết giá, có thể tốn hơn mức cho phép, không có file để gửi, hoặc job đã kết thúc. Chưa gửi gì. |
| `404` | `ai_job_not_found` | Không có job AI này của thư viện, hoặc nó thuộc tài khoản khác. |
| `409` | `idempotency_conflict` | Idempotency key đã dùng cho một yêu cầu khác. Hãy dùng key mới. |
| `409` | `lineage_conflict`, `lineage_cycle` | File tải lên nêu một lần chạy đã được ghi khác đi, hoặc lần chạy đó đã dùng chính kết quả của nó. |
| `404` | `version_not_found` | File không có phiên bản này. |
| `410` | `file_missing` | Bucket không còn file này. |
| `409` | `plan_changed` | `plan` của lần dọn dẹp hoặc xóa hẳn đã quá một giờ, hoặc điều làm căn cứ cho nó đã thay đổi. Chưa làm gì cả: hãy xem trước lại. |
| `404` | `backup_not_found`, `restore_not_found` | Không có bản sao lưu này trong bucket đang kết nối, hoặc không có lần khôi phục này. |
| `409` | `recovery_key_needed`, `recovery_key_exists` | Chưa có khóa khôi phục; hoặc đã có, mà không gửi `replace`. |
| `422` | `wrong_recovery_key` | Bản sao lưu được tạo bằng khóa khác. |
| `409` | `backup_incomplete` | Thiếu một file của bản sao lưu. Không có gì được khôi phục. |
| `422` | `backup_corrupt`, `backup_unsupported` | Bản sao lưu bị hỏng, hoặc thuộc phiên bản mà server này không đọc. Không có gì được khôi phục. |
| `409` | `storage_map_needed` | File của bản sao lưu nằm ở bucket khác: [hãy cho biết chúng đang ở đâu](/vi/guides/library-backups/#cho-biết-file-đang-ở-đâu). |
| `409` | `purge_blocked` | Bucket có nội dung khác ở vị trí của một file. Không có gì bị xóa. |
| `502` | `storage_error` | Bucket không phản hồi. Chưa làm gì cả; hãy thử lại. |
| `409` | `upload_incomplete` | File chưa tới (hết) bucket; hãy gửi file rồi hoàn tất lại. |
| `410` | `upload_expired` | Lần tải lên đã bị bỏ một ngày sau khi liên kết hết hạn; hãy báo lại file. |
| `413` | `upload_too_large` | File lớn hơn 500 MB. Không có gì được lưu. |
| `422` | `content_mismatch` | File trong bucket không phải file đã báo (dung lượng hoặc mã kiểm tra); nó không được thêm. |
| `422` | `storage_check_failed` | Kiểm tra quyền truy cập bucket thất bại (hoặc endpoint không công khai); không có gì được lưu. |
| `429` | `rate_limited` | Quá nhiều request; thử lại sau số giây trong `Retry-After`. |
| `429` | `busy` | Đã chạm giới hạn job: số job đang chạy của tài khoản hoặc tổng số job của server, hoặc đã có 5 lần chạy workflow đang hoạt động; hoặc 100 lần tải lên thư viện chưa xong. Chờ một job hay lần chạy kết thúc (hoặc hủy một cái) thay vì thử lại ngay. |
| `502` | `storage_error` | Bucket không trả lời hoặc từ chối yêu cầu của thư viện media; hãy thử lại, sau đó kiểm tra cấu hình lưu trữ. |
| `503` | `unavailable` | Thư viện media đang tắt; hoặc server không có job container, nên không chạy được job, hoặc không có binding sự kiện, nên các route sự kiện bị tắt, hoặc không có kho skill, nên các route skill và workflow bị tắt; hoặc không phân giải được host `callback_url` của subscription mới (thử lại sau `Retry-After`). |
| `500` | `internal` | Lỗi server không lường trước. |

Tập mã lỗi được định nghĩa trong `worker/src/api/api-http.ts`.

## Giới hạn

- **Giới hạn tốc độ:** khoảng 60 request mỗi phút cho mỗi tài khoản, dùng
  chung với `/mcp` (`MCP_RATE_LIMITER`). Request thiếu key hoặc key không hợp
  lệ bị giới hạn theo IP của client (`AUTH_RATE_LIMITER`, khoảng 30 mỗi phút).
  Cả hai đều là con số gần đúng; xem [Cấu hình](/vi/guides/mcp-server/#cấu-hình).
- **Job:** cùng giới hạn với `multix_run`: `MULTIX_MAX_JOBS_PER_ACCOUNT` job
  đang chạy cho mỗi tài khoản (mặc định 2), `MULTIX_MAX_JOBS_TOTAL` trên server
  (mặc định 10), `wait_seconds` 0–40 (mặc định 25), một giới hạn 30 phút cho
  mỗi job, cùng các giới hạn của server về số output, độ dài và độ phân giải
  video.
- **API key:** tối đa 10 key mỗi tài khoản; chỉ tạo được trong dashboard.
- **Subscription sự kiện:** tối đa 10 subscription đang hoạt động mỗi tài
  khoản; thời gian sống từ 1 giờ đến 90 ngày (mặc định 30 ngày).
- **Skill:** xem [hướng dẫn MCP](/vi/guides/mcp-server/#tự-tạo-skill-của-bạn).
- **Lần chạy workflow:** tối đa 5 đang hoạt động và 50 được lưu mỗi tài khoản;
  lần chạy đang hoạt động không được cập nhật trong 24 giờ (không tiến lên bước
  hay job mới) sẽ hết hạn và giải phóng slot;
  xem [Workflow của skill](/vi/guides/mcp-server/#workflow-của-skill).
- **Body:** object JSON tối đa 64 KiB (khoảng 11 MiB, với tối đa 8 MiB file
  sau khi giải mã, cho `PUT /skills/{skill}/draft`).
