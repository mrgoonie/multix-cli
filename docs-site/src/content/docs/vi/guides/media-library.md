---
title: Thư viện media
description: Duyệt, tìm và sắp xếp mọi file mà tài khoản trên multix server đã tạo, mở bằng liên kết mới, gọi tên file trong lệnh mới, xem file được tạo thế nào và tạo lại, và thêm file từ máy của bạn hoặc từ trước khi có thư viện. Dùng chính bucket R2 hoặc tương thích S3 của bạn.
---

Multix server ([bản hosted](/vi/guides/mcp-server/) hoặc
[tự host](/vi/guides/self-hosted-server/)) giữ danh sách các file mà job lưu vào
bucket của bạn, nên nhiều ngày sau bạn vẫn tìm lại được file mà không cần job id
hay liên kết cũ. File vẫn nằm trong bucket của bạn. Thư viện chỉ giữ thông tin
về file: tên, loại, dung lượng, thời điểm tạo, và được tạo bởi lệnh, nhà cung
cấp và model nào.

Thư viện cũng giữ yêu cầu của từng job, gồm prompt và cài đặt, để bạn xem
[file được tạo thế nào](#file-được-tạo-thế-nào) và tạo lại. Key của bạn và liên kết có
chữ ký không bao giờ nằm trong đó.

## Những gì được thêm vào

Cấu hình [nơi lưu đầu ra](/vi/guides/rest-api/#lưu-trữ-đầu-ra) một lần. Từ đó,
file của mỗi job tự xuất hiện, thường chỉ vài giây sau khi job kết thúc:

- Bạn không cần chờ job hay hỏi kết quả của nó.
- Khi job lỗi, bị hủy hoặc bị sập, những file đã tới bucket vẫn được thêm.
- File chưa tới bucket không bị liệt kê như đã tới. `GET /library` nêu tên nó
  trong `skipped_files` kèm lý do: `too_large` (trên 500 MB), `failed` (lỗi tải
  lên), `not_sent` (job bị dừng trước đó) hoặc `missing` (không thấy trong
  bucket).

Nếu không đọc được bucket hoặc cài đặt lưu trữ của bạn, thư viện thử lại trong khoảng 30 ngày.

Trường nào server không biết, như thời lượng của ảnh hay mã kiểm tra của file có
từ trước khi có thư viện, sẽ là `null`.

## Thêm các file cũ

File của những job chạy trước khi có thư viện được thêm bằng một lần quét. Lần
quét chỉ đọc các thư mục multix đã tạo cho tài khoản của bạn, không bao giờ sửa
hay xóa gì trong bucket. Xem trước rồi mới thêm:

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "dry_run": true }'
curl https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Gửi `{}` để thêm file. Việc quét chạy trên server; route `GET` cho biết số file
đã quét (`scanned`), đã thêm (`added`), đã có sẵn (`existing`), bỏ qua vì không
phải file của job (`excluded`), và đã thay đổi kể từ khi được thêm
(`conflicts`). Nếu bị gián đoạn, lần quét chạy tiếp từ chỗ dừng; chạy lại cũng
không thêm trùng.

Nếu trước đây bạn từng đổi thư mục lưu (`prefix`), hãy nêu các thư mục cũ:
`{ "directories": ["old-folder"] }`, tối đa 5.

## Tải file từ máy của bạn lên

Tạo một API key có scope `library:write` và đặt vào `MULTIX_API_KEY`. Sau đó nêu
tên các file:

```bash
multix library upload logo.png intro.mp4
multix library upload logo.png --dry-run   # chỉ kiểm tra file
```

Mỗi file đi thẳng từ máy bạn tới bucket của bạn, tối đa 500 MB. Nếu đứt giữa
chừng, việc tải được thử lại; chạy lại cùng lệnh sau đó sẽ tiếp tục phần còn dở.
File thư viện đã có sẽ không bị gửi lần hai.

Dùng `MULTIX_REMOTE_URL` hoặc `--url` để chọn server khác.

## Giữ kết quả trên máy trong thư viện

File do các lệnh multix tạo trên máy bạn sẽ nằm lại ở máy. Muốn chúng cũng có
trong thư viện, hãy bật đồng bộ:

```bash
multix library sync on       # từ giờ, file của mỗi lệnh được gửi khi lệnh kết thúc
multix library sync status   # đã gửi gì và còn gì đang chờ
multix library sync off      # dừng; file đã gửi vẫn ở trong thư viện
```

Đồng bộ tắt cho đến khi bạn làm việc này, và khi tắt thì không có gì được gửi.
Thiết lập áp dụng cho máy này và cho tài khoản của key trong `MULTIX_API_KEY`.

- Chỉ gửi file do chính multix tạo, lấy từ
  [lịch sử chạy](/vi/reference/for-ai-agents/#lịch-sử-chạy). Multix không bao
  giờ lục tìm trong thư mục của bạn, và bỏ qua file bạn đã sửa, thay hoặc xóa.
  Multix nhận ra điều đó nhờ mã kiểm tra trong lịch sử chạy. File trên 64 MB do
  phiên bản multix cũ tạo không có mã này (`no_checksum`) nên cũng bị bỏ qua: hãy
  gửi chúng bằng `multix library upload`.
- Server biết tên, dung lượng, mã kiểm tra và loại của file, cùng lệnh, nhà cung
  cấp và model đã tạo ra nó, kèm id lần chạy và các file thư viện mà
  lần chạy đã dùng. Prompt và tên thư mục không được gửi.
- Làm việc offline vẫn ổn: lệnh vẫn thành công, một cảnh báo cho biết file đang
  chờ, và lệnh tạo file tiếp theo sẽ gửi chúng. `multix library sync run` gửi
  ngay; thêm `--dry-run` để chỉ xem danh sách.
- `sync on --since 7d` gồm cả file của 7 ngày qua, và `--project site` gắn nhãn
  cho file.
- Lần chạy với `MULTIX_HISTORY=0` không được ghi lại nên file của nó không được
  gửi.

## Tìm và mở file

**Trong Dashboard**, mở **Thư viện media**. Xem file dạng lưới, danh sách, tường
ảnh hoặc theo ngày, tìm và lọc, rồi chọn một file để xem chi tiết. Bạn cũng có
thể thêm file tối đa 15 MB tại đó. Ảnh tối đa 15 MB và video có hình xem trước trong
danh sách; các file khác hiện loại file. Phần còn lại ở mục
[Xem file toàn màn hình](#xem-file-toàn-màn-hình).

Với bàn phím: phím mũi tên để di chuyển, Enter mở chi tiết, Space để chọn, Shift
cùng mũi tên để chọn nhiều file, `V` xem file toàn màn hình, `F` đánh dấu yêu
thích, `0` đến `5` chấm điểm, và Esc đóng chi tiết hoặc bỏ chọn.

**Từ terminal**, với API key trong `MULTIX_API_KEY`:

```bash
multix library list --kind image --search logo
multix library download med_…            # lưu file về đây
multix library download med_… --link     # hoặc in một liên kết để chia sẻ
```

**Từ trợ lý AI** đã kết nối với [MCP server](/vi/guides/mcp-server/), chỉ cần
hỏi, ví dụ "tìm logo tôi tạo tuần trước". Trợ lý dùng tool `multix_library`, và
`multix_library_manage` để thêm file khi bạn yêu cầu.

**Qua REST:**

```bash
curl "https://mcp.multix.zuey.me/api/v1/library/assets?kind=image&q=logo" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Cả bốn cách đều cho cùng danh sách file với cùng id. Các bộ lọc:

| Tham số | Tác dụng |
|---|---|
| `q` | Các từ trong tên, thẻ, model, lệnh hoặc dự án; không phân biệt hoa thường và dấu. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) hoặc `other`. |
| `source` | `generated` (do job trên server tạo), `synced` (đồng bộ) hoặc `uploaded` (tải lên). |
| `provider`, `model`, `job_id` | Khớp chính xác. |
| `project` | File của dự án này: id hoặc tên dự án, hoặc `none` cho file không thuộc dự án nào. |
| `favorite` | `true` hoặc `false`. |
| `min_rating` | Từ điểm này trở lên, 1 đến 5. |
| `color` | `red`, `orange`, `yellow`, `green`, `blue`, `purple` hoặc `gray`. |
| `review` | `needs_review` (cần duyệt), `approved` (đã duyệt), `rejected` (từ chối), hoặc `none` cho file chưa duyệt. |
| `tags` | File có đủ các thẻ này, cách nhau bằng dấu phẩy. |
| `folder_id` | File nằm ngay trong thư mục này, hoặc `none` cho file không ở thư mục nào. |
| `collection_id` | File của [bộ sưu tập](#bộ-sưu-tập) này. |
| `cost` | `known` hoặc `unknown`: đã biết hay chưa biết chi phí của lượt chạy tạo ra file. |
| `min_cost_usd`, `max_cost_usd` | Chi phí đã biết của lượt chạy đó, tính bằng đô la Mỹ. File chưa rõ chi phí không bao giờ khớp. |
| `used` | `known`: đã được mở, tải xuống hoặc dùng trong một lượt chạy qua multix. `unknown`: chưa ghi nhận lần dùng nào. |
| `from`, `to` | Tạo trong khoảng ngày này (UTC). `to` gồm trọn ngày đó. |
| `limit`, `cursor` | Tối đa 100 file mỗi trang (mặc định 50), mới nhất trước. Truyền `next_cursor` để lấy trang tiếp theo. |

Mỗi file có một `id` không bao giờ đổi và một `ref` dạng `multix://media/med_…`.
Cả hai vẫn dùng được khi liên kết đã hết hạn. Để mở file, xin một liên kết mới:

```bash
curl https://mcp.multix.zuey.me/api/v1/library/assets/med_…/download \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Liên kết dùng được trong một giờ, hoặc theo `expires_seconds` (60 đến 604800), và
không bao giờ lâu hơn
[thời hạn liên kết](/vi/guides/mcp-server/#thời-hạn-liên-kết-và-lưu-giữ) của bạn.
Trong thời gian đó ai có liên kết cũng mở được file, nên hãy giữ nó như mật
khẩu.

Có hai thông tin có thể chưa rõ, và multix không bao giờ đoán:

- **Chi phí** là chi phí của cả lượt chạy tại lúc kết thúc, nên các file của cùng
  một lượt chạy có cùng số tiền. Khi không biết giá, file ghi là chưa rõ, không bao
  giờ ghi $0.
- **Mở lần cuối** được ghi khi file được mở, tải xuống hoặc dùng trong một lượt chạy qua multix. File chưa có
  thông tin này vẫn có thể đang được dùng ở đâu đó, ví dụ qua một liên kết cũ.

`status` cho biết file có mở được không:

| `status` | Ý nghĩa |
|---|---|
| `ready` | File có trong bucket ở lần thấy gần nhất. |
| `disconnected` | File nằm ở bucket khác với bucket đang kết nối. Kết nối lại bucket đó để mở; không có gì bị mất. |
| `missing` | Bucket không còn file này, ví dụ sau khi một quy tắc dọn dẹp xóa nó. |

`public: true` nghĩa là bucket của bạn còn có một địa chỉ công khai
(`public_base_url`). Kiểm tra quyền của thư viện không bảo vệ được file mà bucket
cho mọi người xem.

## Xem file toàn màn hình

Trong Dashboard, mở một file rồi chọn **Xem toàn màn hình**, hoặc nhấn `V` khi đang
ở file đó. Bạn không cần tải file về trước.

| File | Bạn làm được gì |
|---|---|
| Ảnh: PNG, JPEG, WebP, GIF, AVIF tối đa 60 MB | Phóng to, thu nhỏ và di chuyển. Muốn so sánh hai ảnh, chọn cả hai rồi bấm **So sánh**: chúng phóng to và di chuyển cùng nhau. |
| Video: MP4, WebM, MOV | Phát, nhảy tới bất kỳ đoạn nào, đi từng khung hình, lặp lại. Trong danh sách, video phát không tiếng khi con trỏ ở trên nó. |
| Âm thanh: MP3, WAV, OGG, M4A, FLAC | Phát, nhảy tới bất kỳ đoạn nào và lặp lại, trên hình vẽ của âm thanh. |
| 3D: GLB và glTF tối đa 100 MB | Xoay, phóng to, thu nhỏ, phát chuyển động. |
| PDF tối đa 60 MB | Đọc, phóng to, chọn chữ. |
| Markdown, SRT, WebVTT, văn bản thuần, CSV, JSON | Đọc. File trên 1 MB chỉ hiện 1 MB đầu. |

Mọi trình xem đều dùng được bằng chuột, cảm ứng và bàn phím; màn hình có ghi các
phím. Nếu hệ thống của bạn đặt giảm chuyển động, video không tự phát.

Khi một file không hiện được, trình xem cho biết lý do và để bạn tải về:

- **SVG, HTML và XML** chỉ tải về được, vì chúng có thể chạy mã.
- FBX, OBJ, USDZ và glTF nén bằng Draco hoặc KTX2 chưa có trình xem. File glTF để
  texture hoặc hình khối ở file riêng sẽ hiện không có texture đó, hoặc không hiện
  được khi thiếu hình khối.
- PDF có mật khẩu phải tải về để mở.
- Video hoặc âm thanh có phát được hay không tùy vào định dạng trình duyệt hỗ trợ.

File vẫn riêng tư: mỗi phần của file chỉ được gửi sau khi kiểm tra đăng nhập của
bạn. PDF, 3D và file văn bản mở trong một phần tách biệt của trang, phần này không
đọc được tài khoản của bạn và không liên hệ được với trang khác, nên liên kết và ảnh
từ xa trong file không được tải. Xem file không làm đổi **Mở lần cuối**; tải về thì có.

## Sắp xếp file

Bạn có thể đổi tên file, đánh dấu yêu thích, chấm từ 1 đến 5 điểm, gắn màu,
trạng thái duyệt và tối đa 30 thẻ, và xếp file vào thư mục. File trong bucket
không bao giờ bị đổi tên, di chuyển hay sửa, nên liên kết và ref vẫn dùng được.

**Trong Dashboard**, mở một file để sửa chi tiết, hoặc chọn nhiều file và sửa
cùng lúc, tối đa 100 file mỗi lần. Nếu vài file không sửa được, các file còn lại
vẫn được sửa; file bị lỗi vẫn được chọn và cho biết lý do.

**Từ terminal**, với key có scope `library:write`:

```bash
multix library folders create "Chiến dịch xuân"
multix library edit med_… med_… --folder fld_… --add-tags logo,blue --rating 5
multix library edit med_… --name "Logo cuối" --review approved
multix library list --folder fld_… --review approved
multix library tags
```

**Từ trợ lý AI**, chỉ cần yêu cầu, ví dụ "gắn thẻ final cho ba logo hôm nay".
Trợ lý dùng tool `multix_library_organize`.

**Qua REST:**

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/library/assets/edit \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["med_…"], "changes": { "favorite": true, "add_tags": ["logo"] } }'
```

Câu trả lời có một kết quả cho mỗi file, nên hãy xem `failed`. File đổi tên vẫn
giữ phần đuôi, và `original_name` vẫn cho biết tên cũ. Thư mục có thể nằm trong
thư mục khác, tổng cộng tối đa 500. Bạn có thể chuyển một thư mục vào thư mục khác
(`multix library folders move fld_… --in fld_…`), nhưng không thể chuyển vào chính
nó hoặc thư mục con của nó. Xóa thư mục không bao giờ xóa file: những gì trong đó
chuyển lên một cấp. Liên kết và ref tới file vẫn dùng được trong mọi trường hợp.

## Dự án

Một file thuộc một dự án hoặc không thuộc dự án nào. Job hoặc lần tải lên có nhãn dự
án (`project`) đưa file vào dự án cùng tên và tạo dự án nếu chưa có, nên bạn hiếm khi
phải tự tạo:

```bash
multix library projects
multix library projects create "Ra mắt mùa xuân"
multix library edit med_… --project prj_…
multix library list --project "Ra mắt mùa xuân"
```

Sau khi bạn đổi tên dự án, file đến sau với nhãn cũ vẫn vào đúng dự án đó. Xóa dự án
vẫn giữ lại file. Mỗi tài khoản có tối đa 500 dự án.

## Bộ sưu tập

Bộ sưu tập gom file từ bất kỳ thư mục hay dự án nào. Một file có thể ở nhiều bộ sưu
tập mà vẫn chỉ được lưu một lần.

```bash
multix library collections create "Bộ ảnh báo chí"
multix library edit med_… med_… --add-to col_…
multix library list --collection col_…
```

**Bộ sưu tập thông minh** giữ bộ lọc thay vì danh sách file: mọi file khớp, kể cả
file được tạo ngày mai, sẽ tự có trong đó.

```bash
multix library collections create "Ảnh chính đã duyệt" --smart \
  --kind image --review approved --tags hero
```

Trong Dashboard, hãy lọc file rồi chọn **Giữ bộ lọc này thành bộ
sưu tập**. Bạn có thể đổi bộ lọc sau;
`multix library collections show` liệt kê các bộ lọc cũ. Không thể tự thêm file vào
bộ sưu tập thông minh, và nó không thể lọc theo một bộ sưu tập khác. Xóa bộ sưu tập
vẫn giữ lại file. Mỗi tài khoản có tối đa 500 bộ sưu tập.

Trợ lý AI làm được các việc này bằng `multix_library_organize`, còn REST có
`/library/projects` và `/library/collections`
([mọi route](/vi/guides/rest-api/)).

## Dùng file của bạn trong lệnh

Ở bất cứ chỗ nào một lệnh nhận file media, bạn có thể gọi tên một file trong thư
viện thay vì đi tìm liên kết cho nó:

| Tham chiếu | Chỉ đến |
|---|---|
| `multix://media/med_…` | File này, ở phiên bản hiện tại. |
| `multix://media/med_…@2` | Đúng phiên bản 2 của file. |
| `@spring-launch/logo` | File có bí danh `logo` trong dự án "Spring launch". Thêm `@2` để chọn phiên bản. |

**Trong Dashboard**, mở một file rồi chọn **Dùng file này**. multix cho biết bạn có
thể tạo gì từ file đó, rồi mở biểu mẫu đã điền sẵn file. Thêm file khác bằng cách
chọn, kéo từ thư viện, hoặc thả file từ máy tính của bạn. **Xem giá** ước tính chi
phí trước khi bạn chọn **Chạy**. Các quy trình bạn đã cho phép và có nhận file cũng
được gợi ý.

**Từ terminal**, lệnh chạy trên máy của bạn và tải file về trước:

```bash
multix gemini image-to-image --prompt "Đặt logo lên một chiếc cốc giấy" --ref @spring-launch/logo
multix media optimize --input multix://media/med_… --output small.mp4
multix library actions med_…              # những lệnh nhận file này
multix library resolve @spring-launch/logo # hiện đang chỉ đến file và phiên bản nào
```

Nếu trên máy có file hoặc thư mục thật trùng đường dẫn, nó được ưu tiên hơn tham
chiếu bắt đầu bằng `@`.

**Qua REST và từ trợ lý AI**, đặt tham chiếu vào `inputs` của `POST /jobs` hoặc
`multix_run`, hoặc vào option nhận URL media:

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "command": "gemini analyze",
        "options": { "prompt": "Mô tả logo này" },
        "inputs": { "files": "@spring-launch/logo" } }'
```

Input `url` của [workflow trong skill](/vi/guides/mcp-server/#workflow-của-skill) cũng
nhận tham chiếu. `media_inputs` trong kết quả liệt kê từng file đã dùng cùng
`pinned_ref`, luôn chỉ đúng phiên bản đó.

**Tham chiếu chỉ được đọc ở các input này.** Cùng đoạn chữ đó trong prompt vẫn chỉ
là chữ. Mỗi lệnh nêu rõ nhận loại file nào, và tham chiếu tới loại khác bị từ chối
trước khi tốn bất kỳ chi phí nào.

**Phiên bản được chốt khi bạn gửi lệnh.** Nếu bạn đổi bí danh hoặc gán nó cho file
khác trong lúc lượt chạy đang chờ, lượt chạy vẫn dùng file bạn đã chọn. Ngay trước
khi bắt đầu, multix kiểm tra lại rằng file còn đó và là của bạn, rồi tạo một liên
kết ngắn hạn không bao giờ được hiển thị hay lưu lại.

### Đặt bí danh cho file

```bash
multix library edit med_… --project prj_… --alias logo
multix library edit med_… --alias none     # gỡ bí danh
```

Trong một dự án, mỗi bí danh thuộc về một file, nên file phải nằm trong dự án. Bí
danh viết thường, không dấu; khoảng trắng và ký hiệu khác thành `-`, nên `Hero Shot`
là `hero-shot`. Tên dự án trong tham chiếu cũng viết theo cách đó. File chuyển sang
dự án khác giữ nguyên bí danh; nếu ở đó bí danh đã có file dùng, việc chuyển bị từ chối.

Tham chiếu không dùng được sẽ dừng lượt chạy trước khi tốn chi phí:

| Lỗi | Ý nghĩa |
|---|---|
| `not_found` | Thư viện của bạn không có file, phiên bản, dự án hay bí danh đó. |
| `ambiguous_reference` | Hai dự án của bạn có cách viết giống nhau. Đổi tên một dự án, hoặc dùng id: `@prj_…/logo`. |
| `incompatible_media` | Input này nhận loại file khác. |
| `input_too_large` | File lớn hơn mức 200 MB mà job nhận cho mỗi file. |
| `file_missing`, `storage_disconnected` | File không còn trong bucket, hoặc nằm ở bucket hiện không kết nối. |
| `insufficient_scope` | API key không có scope `library:read`. |
| `alias_taken`, `alias_needs_project` | Khi đặt bí danh: file khác trong dự án đã dùng, hoặc file chưa thuộc dự án nào. |

## File được tạo thế nào

Mở một file trong Dashboard và chọn **File này được tạo thế nào**. Trang này cho thấy
các phiên bản, những lần chạy tạo ra file kèm prompt, cài đặt, model, chi phí và các
file đã dùng, cùng những lần chạy đã dùng file đó về sau.

```bash
multix library lineage med_…       # các lần chạy trước và sau một file
multix library provenance med_…    # prompt, cài đặt, input và chi phí của lần chạy
multix library uses med_…          # mọi lần chạy đã đọc file
multix library versions med_…      # các phiên bản, mới nhất trước
multix library compare med_…@1 med_…@2
```

Mỗi input được giữ kèm thứ tự và đúng phiên bản, nên bản ghi vẫn đúng khi file có
phiên bản mới. `lineage` đi theo 5 lần chạy về mỗi phía; `--depth` nhận từ 1 đến 10,
và `truncated` cho biết khi còn nữa.

Giá trị chứa một key bạn đã lưu hoặc một liên kết có chữ ký sẽ không được giữ, và văn
bản rất dài bị cắt bớt. `redacted` nêu tên chúng. File được tạo trước khi có bản ghi
này, và file gửi bằng [đồng bộ](#giữ-kết-quả-trên-máy-trong-thư-viện), có
`parameters_known: false`: multix nói rõ điều gì chưa biết thay vì đoán. Chi phí chưa
biết là `null`, không phải 0.

### Tạo lại một file

**Tạo lại** mở biểu mẫu với cài đặt của lần chạy đầu. Đổi những gì bạn muốn, xem giá
rồi chạy. Kết quả là một phiên bản mới của chính file đó; các phiên bản trước vẫn còn,
và **Dùng phiên bản này** đưa một phiên bản bất kỳ thành bản hiện tại. Nếu lần chạy có
nhiều kết quả, chỉ kết quả ở cùng vị trí và cùng loại file thành phiên bản mới. Các
kết quả khác là file mới.

```bash
multix library rerun med_… --preview                 # sẽ chạy gì, giá, còn thiếu gì
multix library rerun med_… --set seed=8 --max-cost 0.10
multix library edit med_… --file-version 1           # phiên bản 1 lại là bản hiện tại
```

Tạo lại là một lần chạy mới: tốn chi phí như thường và qua cùng các bước kiểm tra giá
và [ngân sách](/vi/guides/usage-and-budgets/#ngân-sách). Nó dùng đúng phiên bản input
mà lần chạy đầu đã dùng, không phải bản mới hơn.

Không giá trị nào được tự điền thay bạn. Bản xem trước liệt kê điều đang vướng, và
không có gì chạy cho đến khi bạn xử lý xong:

| Vấn đề | Cách xử lý |
|---|---|
| `origin_unknown` | File được tải lên nên không có lần chạy nào để lặp lại. |
| `parameters_unknown` | Tự cung cấp các option. |
| `parameter_redacted` | Cung cấp lại giá trị này. |
| `input_unavailable` | Chọn file khác bằng `--input <tên>=<file>`. |
| `model_retired`, `model_unknown` | Nêu model cần dùng: `--set model=…`. |
| `key_missing` | Lưu key của nhà cung cấp. |
| `budget_required` | Đặt `--max-cost`. |
| `command_unavailable`, `request_refused` | Server không còn chạy được yêu cầu này; thông báo nêu lý do. |

`setting_kept`, `setting_added` và `model_deprecated` không chặn lần chạy. Chúng cho
biết điều gì khác lần đầu, như một giá trị mặc định đã đổi.

### Dùng lại kết quả thay vì trả tiền lần nữa

Mỗi lần chạy đều tạo ra kết quả mới, kể cả khi bạn yêu cầu cùng một thứ hai lần. Muốn
nhận lại kết quả cũ, hãy yêu cầu rõ: tick ô trong biểu mẫu ở Dashboard, thêm `--reuse`
vào `library rerun`, hoặc gửi `"reuse": true` cùng job qua REST hay MCP.

Kết quả đã lưu chỉ được trả lại khi lệnh, nhà cung cấp, model, mọi cài đặt và nội dung
các file input đều giống hệt, và file kết quả vẫn còn trong bucket. Khi đó không có gì
được gửi tới nhà cung cấp. Câu trả lời có `reuse.hit: true`, `job_id` của lần chạy gốc
và `new_cost_usd: 0`; chi phí gốc chỉ được tính một lần trong thống kê của bạn.

Nếu không, job vẫn chạy và tốn chi phí như thường, và `reuse.reason` nêu lý do:

| Lý do | Ý nghĩa |
|---|---|
| `no_match` | Bạn chưa có lần chạy nào hoàn tất với đúng yêu cầu này. |
| `output_missing`, `storage_disconnected` | Hiện không đọc được kết quả hoặc bucket của bạn. |
| `input_hash_unknown` | Input là liên kết web hoặc file không có mã kiểm tra nên không so sánh được nội dung. |
| `model_not_fixed` | Lệnh tự chọn model. Hãy nêu rõ một model. |
| `not_reusable` | Kết quả của lệnh này không được dùng lại, như của các lệnh `media`. |

Kết quả không bao giờ được dùng chung giữa các tài khoản. Để gửi lại một yêu cầu an
toàn sau khi mất kết nối, hãy dùng [idempotency key](/vi/guides/rest-api/#chạy-job-và-theo-dõi):
nó tìm job mà yêu cầu đó đã khởi chạy, đang chạy hay đã xong, và không xét các lần
chạy khác.

## File của bạn tốn bao nhiêu

Mở **Thư viện → Chi phí** trong Dashboard, hoặc hỏi từ terminal, qua REST hay MCP. Số
tiền lấy từ [bản ghi sử dụng](/vi/guides/usage-and-budgets/#chi-phí-được-tính-thế-nào)
của chính các lần chạy đó: thư viện chỉ đọc lại và không tính thêm khoản nào.

```bash
multix library costs                              # 30 ngày qua, theo dự án
multix library costs --by model --from 2026-12-01 # hoặc asset, media_type, provider
multix library costs med_…                        # tạo một file tốn bao nhiêu
```

Một khoảng thời gian dài tối đa 400 ngày. Mọi số tiền tính bằng đô la Mỹ.

- **Mỗi lần chạy chỉ tính một lần.** Chi phí được chia đều cho các file mà lần chạy tạo
  ra: lần chạy $1 có bốn file thì mỗi file $0.25, và tổng vẫn là $1 dù bạn dùng lại
  bao nhiêu lần. Lần thử hỏng đã bị tính tiền cũng nằm trong chi phí của kết quả.
- **Tiền dùng vào việc gì** được tách riêng: tạo media (`generation`), chỉnh sửa
  (`editing`), mô tả hoặc chép lời (`enrichment`) và `other`.
- **Số tiền đến từ đâu** được ghi kèm: hóa đơn của nhà cung cấp, hoặc bảng giá với
  phiên bản và ngày. `status` là `settled` (nhà cung cấp đã báo), `estimated`,
  `mixed`, `partial` hoặc `unknown`.
- **Không biết thì ghi là không biết.** Lần chạy không rõ giá được đếm trong
  `unknown_runs` và không bao giờ tính là $0. Khi không biết gì cả, `known_usd` là
  `null`.
- **Khoản chi không ra file** cũng được liệt kê: lần chạy không tạo file nào, và kết quả
  không có trong thư viện.
- **Lịch sử thiếu thì nói là thiếu.** `coverage` cho biết các lần chạy được ghi từ khi
  nào và bao nhiêu file có lần chạy không được ghi, như file tạo trước đó hoặc
  file tải lên. Khi đó chi phí thật cao hơn số hiển thị.

Trang của một file cho biết file đó tốn bao nhiêu, và ghi riêng các file nguồn tốn bao
nhiêu. Nhiều file có thể chung một nguồn, nên đừng cộng các tổng này lại: hãy dùng
báo cáo.

### Lưu trữ tốn bao nhiêu

Bucket do nhà cung cấp của nó tính tiền, không qua multix, nên chi phí lưu trữ là ước
tính và không bao giờ cộng vào khoản chi: số byte trong thư viện nhân với giá mỗi GB
(10^9 byte) mỗi tháng. Với Cloudflare R2, giá là giá niêm yết của lưu trữ tiêu chuẩn,
$0.0185, chưa trừ phần miễn phí và chưa gồm giá request. Với bucket khác, giá là không
biết cho đến khi bạn nhập:

```bash
multix library storage-rate 0.023     # USD mỗi GB mỗi tháng
multix library storage-rate default   # dùng lại giá niêm yết, nếu có
```

### Tìm file không ai dùng

`multix library unused --days 90` liệt kê các file không được mở, tải về, dùng trong
lần chạy hay tạo ra trong thời gian đó, file lớn nhất trước. Lệnh không xóa gì cả.

File chỉ có trong danh sách khi multix có thể thấy mọi lần dùng trong suốt thời gian
đó, cộng 7 ngày mà một liên kết cũ còn mở được. Nếu không, file chỉ được đếm trong
`not_known`:

| Lý do | Ý nghĩa |
|---|---|
| `too_new` | File chưa có mặt trong suốt thời gian đó. |
| `not_watched` | Một phần thời gian đó chưa ghi lại các lần dùng. |
| `public` | Bucket mở công khai trên web, nên có lần dùng không đi qua multix. |
| `disconnected` | Bucket không còn được kết nối. |

### Nhận báo khi vượt mức

Mỗi cảnh báo theo dõi một con số: `spend_usd`, `unknown_runs`, `storage_bytes`,
`storage_usd` (mỗi tháng) hoặc `unused_bytes`, cho mọi thứ hoặc một dự án.

```bash
multix library alerts create "Client A" --metric spend_usd --threshold 20 --days 30 --project prj_…
multix library alerts                 # tình trạng từng cảnh báo
```

Cảnh báo đã vượt mức hiện trên trang Chi phí và được ghi một lần vào hoạt động của tài
khoản. Server kiểm tra mỗi giờ khi có lần chạy được ghi, và mỗi ngày nếu không. Cảnh báo
không bao giờ dừng một lần chạy: muốn vậy, hãy đặt
[ngân sách](/vi/guides/usage-and-budgets/#ngân-sách). Khi một con số không biết được,
cảnh báo nói rõ như vậy thay vì im lặng. Một tài khoản có tối đa 50 cảnh báo.

## Quyền truy cập

API key cần [scope](/vi/guides/rest-api/#scope) `library:read` để liệt kê và mở
file, và `library:write` để tải lên, gắn
nhãn, sắp xếp file hoặc bắt đầu quét. Dùng file của thư viện trong một lượt chạy cần
`jobs` và `library:read`. Tạo lại một file cần cả ba. Các scope này không được tick sẵn, và key tạo
trước đây không có: hãy tạo key mới. Báo cáo chi phí và tình trạng
cảnh báo cần `library:read` và `usage`. Mỗi tài khoản chỉ thấy file của mình.

## Tắt thư viện

Nếu bạn vận hành server, đặt `MULTIX_LIBRARY_ENABLED=false` rồi khởi động lại
(hoặc deploy lại) để tắt thư viện. Job, nơi lưu và mọi thứ khác hoạt động như
cũ, không file nào trong bucket bị động đến, và danh sách được giữ nguyên. Khi
bật lại, chạy lần quét ở trên để thêm file của các job đã chạy trong lúc tắt.
