---
title: Sử dụng, chi phí và ngân sách
description: Xem tài khoản trên multix server chạy gì và tốn bao nhiêu, đặt ngân sách để cảnh báo hoặc chặn job mới, xem chi tiết một lượt chạy, đồng bộ lịch sử CLI, xuất hoặc xóa dữ liệu, từ dashboard, REST API hoặc MCP.
---

Multix server ([bản hosted](/vi/guides/mcp-server/) hoặc
[tự host](/vi/guides/self-hosted-server/)) ghi lại mọi job mà `multix_run` và
`POST /api/v1/jobs` khởi chạy cho tài khoản của bạn. Bản ghi gồm lệnh, nhà cung
cấp, model, thời gian, kết quả, token, credit và chi phí. Bản ghi không bao giờ
chứa prompt, tham số lệnh, nội dung đầu ra, key hay link đầu ra.

Mở từ **Sử dụng & ngân sách** trong `/dashboard`. Các trang này,
[REST API](#rest-api) và công cụ [`multix_usage`](#mcp) đọc cùng một sổ ghi, nên
số liệu khớp nhau.

| Tab | Nội dung |
|---|---|
| Tổng quan | 30 ngày gần nhất: chi phí đã biết, lượt chưa rõ chi phí và chưa chắc tính phí, tỷ lệ thành công, thời gian chạy, model và nhà cung cấp dùng nhiều nhất, ngân sách, số dư nhà cung cấp và tình trạng ghi nhận kết quả. |
| Sử dụng & chi phí | Cùng các số liệu đó cho khoảng thời gian và múi giờ bất kỳ, lọc theo nhà cung cấp, model, tác vụ, cảnh, lệnh, nguồn, trạng thái, client hoặc dự án, kèm bảng phân tích, danh sách lượt chạy và xuất CSV hoặc JSON. |
| Ngân sách | Các giới hạn chi tiêu và công tắc ghi log gỡ lỗi. |
| Lượt chạy | Chi tiết một lượt chạy: thời gian chờ, nạp đầu vào, chạy lệnh và tải lên, lúc gửi, chờ kết quả và tải xuống từ nhà cung cấp, báo giá trước khi chạy, chi phí và nguồn của chi phí. |
| Hoạt động | Job đã bắt đầu và kết thúc, file job đã lưu, đăng nhập, client đã kết nối, thay đổi key, lưu trữ và ngân sách, các lần nhập, xuất và xóa dữ liệu. |

## Chi phí được tính thế nào

- Chi phí **đã báo hoặc đã xuất hóa đơn** đến từ nhà cung cấp, hoặc là số tiền
  bạn nhập từ hóa đơn. Chi phí **ước tính** lấy từ bảng giá niêm yết mà multix
  lưu, kèm nguồn và ngày.
- **Chưa rõ không phải là 0.** Một lượt chạy có thể đã tốn tiền nhưng không có
  giá được liệt kê là lượt chưa rõ chi phí. Giá trị đó là `null` trong API và
  không nằm trong tổng, nên khi còn lượt như vậy thì chi phí đã biết chỉ là cận
  dưới.
- Một lượt chạy là **chưa chắc tính phí** khi đã tới nhà cung cấp rồi lỗi hoặc
  dừng, nên chưa ai biết có bị tính tiền hay không.
- Một thao tác ở nhà cung cấp chỉ được tính một lần. Gửi job, hỏi trạng thái và
  tải kết quả là các lượt chạy riêng của cùng một thao tác, và chỉ một lượt mang
  chi phí.
- Credit hiển thị theo từng nhà cung cấp và không bao giờ cộng gộp giữa các nhà
  cung cấp.
- Các bảng phân tích cho biết chi phí trên mỗi đầu ra của từng tác vụ và từng
  cảnh. Chỉ lượt `multix scene render` chạy cho đúng một cảnh (`--scene <id>`)
  mới có cảnh. Các lệnh khác không cho biết chúng phục vụ cảnh nào: hãy dùng một
  [dự án](#dự-án-và-client) cho mỗi cảnh để theo dõi chi phí.

Để ghi khoản hoàn tiền, chỉnh sửa hoặc số tiền trên hóa đơn, mở lượt chạy trong
tab **Lượt chạy** và dùng mục **Điều chỉnh**. Bản ghi gốc được giữ nguyên. Số
tiền hóa đơn ghi trên lượt hỏi trạng thái hoặc lượt tải kết quả là số tiền của cả
thao tác, nên nó thay chi phí của các lượt còn lại.

Các bước với nhà cung cấp trong dòng thời gian do chính lệnh ghi lại. Chúng không
có ở lượt chạy của phiên bản multix cũ và ở job bị dừng trước khi kịp ghi. Lệnh
nhận kết quả theo luồng không có bước tải xuống riêng.

## Ngân sách

Một ngân sách áp dụng cho toàn tài khoản, hoặc một dự án, nhà cung cấp, model,
client hay tác vụ, theo ngày, tuần, tháng (UTC) hoặc khoảng ngày bạn chọn. Mỗi
tài khoản giữ được 50 ngân sách.

- **Chỉ cảnh báo** ghi vào Hoạt động khi ngân sách qua mức 50, 80 và 100 phần
  trăm, hoặc các mức bạn đặt.
- **Chặn** còn từ chối job mới sẽ làm ngân sách vượt giới hạn. Kết quả là `402`
  `budget_exceeded` qua REST và một kết quả lỗi qua MCP, và không có gì được
  chạy.

Trước khi job chạy, multix giữ chỗ mức giá cao nhất trong ước tính. Bước kiểm
tra và bước giữ chỗ là một, nên hai job khởi chạy cùng lúc không thể cùng lấy
phần còn lại của ngân sách. Khi job kết thúc, khoản giữ được thay bằng chi phí
của job. Job chưa từng chạy thì trả lại khoản giữ. Khi chưa rõ job có bị tính
tiền hay không, khoản giữ còn nguyên cho tới khi bạn nhập số tiền trên hóa đơn.

Những điều ngân sách chặn không làm được:

- Không dừng được chi tiêu bên ngoài server này, như lượt chạy CLI trên máy bạn
  hoặc việc dùng trực tiếp nhà cung cấp. Lượt chạy CLI đã đồng bộ được tính,
  nhưng chỉ sau khi đồng bộ.
- Ước tính không phải lúc nào cũng là mức trần. Khi nhà cung cấp tính cao hơn
  ước tính, giới hạn có thể bị vượt đúng phần chênh đó. Chi tiết lượt chạy cho
  biết báo giá có phải mức trần đã được chứng minh hay không.
- Job không biết giá bị từ chối theo mặc định, kể cả khi bạn đổi một ngân sách
  chỉ cảnh báo sang chặn. Bạn có thể đặt số tiền giữ cho mỗi job như vậy, hoặc
  chọn cho phép chúng.
- Ngân sách theo model chỉ áp dụng cho job có nêu tên model.

Khi không truy cập được sổ ghi, tài khoản có ngân sách ở chế độ chặn nhận `503`
cho job mới, vì không kiểm tra được ngân sách. Nếu không có ngân sách chặn, job
vẫn chạy và được ghi lại khi kết thúc, không kèm dự án và client.

Dự báo giả định bạn tiếp tục chi tiêu với cùng tốc độ tới cuối kỳ. Đó không phải
hóa đơn.

Ngân sách chặn hoặc cảnh báo job mới. Để được báo khi khoản chi, dung lượng lưu trữ hay số
lượt chưa rõ chi phí vượt một mức mà không dừng gì cả, hãy đặt
[cảnh báo của thư viện](/vi/guides/media-library/#nhận-báo-khi-vượt-mức). Thư viện cũng
cho biết [mỗi file tốn bao nhiêu](/vi/guides/media-library/#file-của-bạn-tốn-bao-nhiêu).

[Mô tả bằng AI](/vi/guides/media-library/#để-ai-mô-tả-file) cho file trong thư viện được ghi là
lượt chạy `library-ai describe`, còn [tìm theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa)
là `library-ai embed` (chuẩn bị file) và `library-ai search`. Chúng tính vào ngân sách của bạn
và dùng chung một giới hạn riêng theo tháng.

## Dự án và client

Truyền `project` cho `multix_run` hoặc `POST /jobs` (1 đến 64 chữ cái, chữ số,
`.`, `_` hoặc `-`) để nhóm lượt chạy, ví dụ theo khách hàng hoặc website. Client
là MCP client đã kết nối hoặc API key đã khởi chạy job.

## Thêm lượt chạy từ CLI

Lượt chạy trên máy bạn không được gửi đi đâu nếu bạn không yêu cầu:

```bash
export MULTIX_API_KEY=mxk_…              # key có scope usage:import
multix history sync --dry-run            # số lượng và một bản ghi mẫu; không gửi gì
multix history sync --since 7d --project website
```

Lệnh này gửi thời điểm, thời lượng, lệnh, nhà cung cấp, model, trạng thái, id
cảnh, kích thước đầu ra, id job của nhà cung cấp, mức sử dụng và chi phí từ
[ledger lịch sử chạy](/vi/reference/for-ai-agents/) trên máy. Lệnh không gửi tham
số, prompt, đường dẫn hay nội dung lỗi. Mỗi lượt chạy có khóa là id lịch sử của
nó, nên bạn có thể chạy lại lệnh an toàn. Lượt chạy bắt đầu hoặc kết thúc muộn hơn
hiện tại quá một giờ, hoặc ghi chi phí trên 10.000 USD hay hơn một tỷ credit, bị
từ chối. Lượt đồng bộ có thể làm tăng chi phí của job mà
server này đã chạy, nhưng không bao giờ làm giảm chi phí đó hay giải phóng khoản
ngân sách đang giữ cho job. Với server của riêng bạn, truyền
`--url <origin>` hoặc đặt `MULTIX_REMOTE_URL`. Cả hai biến được đọc từ shell hoặc
`~/.multix/.env`, không bao giờ từ `.env` của project.

Để so sánh offering giữa máy của bạn và server mà không gửi lượt chạy nào, dùng
[`multix catalog usage --remote`](/vi/commands/catalog/#lần-chạy-trên-server).

## Số dư nhà cung cấp

Tab Tổng quan cho biết còn lại bao nhiêu ở mỗi nhà cung cấp cho phép multix đọc
bằng key bạn đã lưu:

| Nhà cung cấp | Đơn vị |
| --- | --- |
| fal, Fish Audio, OpenRouter, WaveSpeed | USD |
| HeyGen | USD hoặc credit, tùy gói |
| Runway, Sume, TopView (key Legacy) | credit |
| ElevenLabs | số ký tự còn lại trong kỳ thanh toán |
| VieNeu | số token key còn dùng được |

Key fal cần quyền `billing:usage:read`; key OpenRouter của một tổ chức phải là
management key hoặc key của admin. Key bị từ chối được ghi là bị từ chối. Các nhà
cung cấp khác được ghi là không hỗ trợ.

multix đọc mỗi số dư nhiều nhất mỗi giờ một lần khi tài khoản có lượt chạy, còn
lại mỗi ngày một lần, và đọc ngay khi bạn bấm **Làm mới số dư**. Các request này
chỉ đọc và không tốn phí. Khi một lần đọc bị lỗi, số gần nhất vẫn giữ nguyên cùng
thời điểm đọc ("Tính đến"); số dư multix chưa đọc được lần nào thì để trống, không
phải 0.

**Chưa rõ nguồn** so hai con số trong 30 ngày qua: số dư đã giảm bao nhiêu, và
multix đã ghi nhận bao nhiêu chi tiêu cho nhà cung cấp đó trong cùng thời gian.
Chênh lệch thường do key đó được dùng ở nơi khác, do lượt chạy chưa rõ chi phí,
hoặc do ước tính khác với số tiền thật. ElevenLabs có thể tính nhiều hoặc ít ký tự
hơn số ký tự của văn bản, tùy model. Những giờ số dư tăng lên (nạp tiền hoặc sang
kỳ mới) được bỏ qua, và số đọc bằng hai key khác nhau không bao giờ được so với
nhau. Phép so này không bao giờ sửa lượt chạy.

## Log gỡ lỗi

Để tìm hiểu job từ xa bị lỗi, bật log gỡ lỗi trong tab **Ngân sách**. Khi đó
multix giữ phần cuối đầu ra lỗi của mỗi job từ xa, đã xóa key và URL. Mỗi log bị
xóa sau 7 ngày, công tắc tự tắt sau 7 ngày, và mỗi lần xem log được ghi vào Hoạt
động. Tắt đi sẽ xóa các log.

## Lưu giữ, xuất và xóa

- Lượt chạy và hoạt động được giữ 400 ngày.
- **Xuất CSV** và **Xuất JSON** ghi tối đa 10.000 lượt chạy của bộ lọc hiện tại.
- **Xóa dữ liệu sử dụng** trong tab Sử dụng & chi phí xóa mọi lượt chạy, điều
  chỉnh, khoản giữ, log gỡ lỗi và lịch sử số dư. Ngân sách và nhật ký hoạt động vẫn còn.
  Ngân sách khi đó bắt đầu lại từ 0.
- Mỗi hoạt động mang mã băm của hoạt động trước nó. **Kiểm tra chuỗi** báo khi
  có mục bị sửa hoặc bị xóa. Nó không bảo vệ trước người có thể ghi lại toàn bộ
  database.

Mỗi tài khoản có database riêng. Không request nào đọc được lượt chạy của tài
khoản khác.

## REST API

Các route này cần quyền về mức sử dụng. Bạn có thể [thêm quyền cần thiết](/vi/guides/rest-api/#scope)
cho API key đang dùng trên Dashboard.

| Scope | Cho phép |
|---|---|
| `usage` | Đọc mức sử dụng, ngân sách, hoạt động và số dư, và xuất dữ liệu. |
| `usage:import` | Chỉ `POST /usage/import`, route mà `multix history sync` dùng. Key này chỉ thêm lượt chạy, không giảm được chi phí của job mà server đã ghi. |
| `usage:manage` | Thay đổi ngân sách, thêm điều chỉnh, làm mới số dư và xóa dữ liệu sử dụng. |

Đừng trao `usage:manage` cho agent đang bị ngân sách giới hạn chi tiêu: có scope
này, key có thể nâng giới hạn.

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" \
  "https://multix.zuey.me/api/v1/usage/summary?from=2026-12-01&provider=gemini"

curl -s -X POST -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Monthly cap","scope":"account","period":"month","limitUsd":50,"mode":"block","unknownPrice":"block"}' \
  "https://multix.zuey.me/api/v1/budgets"
```

Danh sách route nằm trong [bảng REST API](/vi/guides/rest-api/), còn schema nằm
trong [`/api/docs`](https://multix.zuey.me/api/docs).

## MCP

`multix_usage` trả về số lượt chạy, tỷ lệ thành công, chi phí đã biết, số lượt
chưa rõ chi phí, thời gian chạy, model và nhà cung cấp dùng nhiều nhất, và từng
ngân sách kèm dự báo. Công cụ nhận `from`, `to`, `provider` và `project`, và chỉ
đọc.
