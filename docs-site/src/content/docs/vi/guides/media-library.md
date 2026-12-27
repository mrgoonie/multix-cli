---
title: Thư viện media
description: Duyệt, tìm và sắp xếp mọi file mà tài khoản trên multix server đã tạo, mở bằng liên kết mới, gọi tên file trong lệnh mới, xem file được tạo thế nào và tạo lại, thêm file từ máy của bạn hoặc từ trước khi có thư viện, và dọn dẹp với thùng rác không bao giờ tự xóa. Dùng chính bucket R2 hoặc tương thích S3 của bạn.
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

Đặt `MULTIX_API_KEY` thành API key có [quyền `library:write`](/vi/guides/rest-api/#scope).
Sau đó nêu tên các file:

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

Option thiếu giá trị sẽ bị từ chối trước khi gửi bất cứ điều gì, chẳng hạn khi biến
shell trong `--title "$TITLE"` hay `--url $SERVER` bị rỗng.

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
| `q` | Các từ trong tên, mô tả, thẻ, model, lệnh hoặc dự án; không phân biệt hoa thường và dấu. |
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
| `missing` | Bucket không còn file này, ví dụ sau khi quy tắc vòng đời (lifecycle) của bucket xóa nó. [Kiểm tra file bị mất](#tìm-file-trùng-và-file-bị-mất). |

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

`setting_kept`, `setting_added`, `settings_unknown` và `model_deprecated` không chặn
lần chạy. Chúng cho biết điều gì khác lần đầu, như một giá trị mặc định đã đổi.
`settings_unknown` xuất hiện với các file có từ trước khi lần chạy được ghi lại: chỉ
những option và input bạn cung cấp mới được gửi đi, và bạn luôn phải tự nêu model.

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
| `input_hash_unknown` | Input là liên kết web hoặc file không có mã kiểm tra, hoặc có địa chỉ web trong tham số, prompt hay JSON của `--input`, nên không so sánh được nội dung phía sau. |
| `model_not_fixed` | Lệnh tự chọn model. Hãy nêu rõ một model. |
| `not_reusable` | Kết quả của lệnh này không được dùng lại, như của các lệnh `media`. |

Kết quả không bao giờ được dùng chung giữa các tài khoản. Để gửi lại một yêu cầu an
toàn sau khi mất kết nối, hãy dùng [idempotency key](/vi/guides/rest-api/#chạy-job-và-theo-dõi):
nó tìm job mà yêu cầu đó đã khởi chạy, đang chạy hay đã xong, và không xét các lần
chạy khác.

## Để AI mô tả file

Model AI có thể viết mô tả ngắn và thẻ cho file, để tìm được file theo nội dung bên trong.
Tính năng này **tắt** cho tới khi bạn bật. Khi đang tắt, không có gì được gửi tới model
nào: tải file lên, chạy lệnh, quét hay khôi phục đều không gửi.

**Trong Dashboard**, mở **Thư viện → Mô tả bằng AI**. Chọn những gì bạn cho phép, xem trước,
rồi bắt đầu job. Bằng CLI:

```bash
multix library ai settings --on --content details,prompt --monthly-budget 0.50
multix library ai preview --kind image --limit 20      # miễn phí, không gửi gì
multix library ai start --kind image --limit 20 --max-usd 0.01
multix library ai job ai_…                             # xem đã tới đâu
```

### Những gì bạn quyết định

| Cài đặt | Mặc định | Ý nghĩa |
|---|---|---|
| Model | `gemini-3.5-flash-lite` | Model Gemini hoặc OpenAI đã biết giá, trả bằng [key của nhà cung cấp](/vi/guides/rest-api/#provider-key) lưu trong tài khoản. |
| `details` | có gửi | Tên, loại, độ dài, dự án và thẻ của bạn. |
| `prompt` | không gửi | Prompt đã tạo ra file. |
| `image` | không gửi | Chính bức ảnh, với file ảnh. Chỉ với model Gemini. |
| Ngôn ngữ | Tiếng Anh | Hoặc tiếng Việt. |
| Ngân sách tháng | 1 USD | Cho mọi job cộng lại, trong một tháng dương lịch (UTC). |
| Số file mỗi job | 50 | Nhiều nhất cho một job, tối đa 500. |
| Giữ lại | không có | Các dự án có file không bao giờ được gửi. |

Bản xem trước nêu tên nhà cung cấp, hiện đúng nội dung sẽ gửi cho file đầu tiên, số file bị bỏ
qua kèm lý do, chi phí dự kiến và chi phí cao nhất.

### Có thể tốn bao nhiêu

Trước mỗi yêu cầu, multix giữ chỗ số tiền cao nhất mà yêu cầu đó có thể tốn. Nếu số này không
vừa giới hạn của job (`--max-usd`), ngân sách tháng của tính năng này hoặc một trong các
[ngân sách](/vi/guides/usage-and-budgets/#ngân-sách) của bạn, yêu cầu không được gửi và job
tạm dừng kèm lý do. Khi không ai biết giá của model cũng vậy. Các job chạy cùng lúc dùng
chung những giới hạn này.

- Mỗi phiên bản của file chỉ làm một lần với mỗi model. Job sau bỏ qua file đó, trừ khi bạn
  thêm `--again`.
- Chi phí mô tả xuất hiện trong [File tốn bao nhiêu](#file-của-bạn-tốn-bao-nhiêu) dưới mục `enrichment` của file, và
  trong [mức sử dụng](/vi/guides/usage-and-budgets/).
- Khi yêu cầu không có phản hồi, nhà cung cấp có thể đã tính tiền. Số tiền giữ chỗ vẫn được
  giữ và yêu cầu không tự gửi lại; `retry` sẽ gửi lại.
- Khi phản hồi không cho biết đã dùng bao nhiêu token, chi phí cao nhất được ghi nhận cho nó.

### Tạm dừng, hủy và gỡ bỏ

`multix library ai pause|resume|cancel|retry <job>` điều khiển job; file đã xong vẫn giữ mô
tả. `retry` gửi lại các file bị lỗi, không có phản hồi hoặc còn lại khi bạn hủy job, trừ những
file mà một job khác đã nhận sau đó. Khi bạn tắt
tính năng, hoặc cho phép ít hơn lúc bắt đầu job, job đó bị hủy hẳn: hãy bắt đầu job mới cho các
file còn lại.
`multix library ai clear` gỡ mọi thứ model đã viết.

### Nội dung của bạn vẫn là của bạn

- Model không bao giờ thay mô tả bạn viết và không bao giờ xóa thẻ của bạn. File bạn đã tự mô
  tả sẽ được bỏ qua.
- Trang của file cho biết model nào viết mô tả và thẻ nào do AI đặt. Sửa mô tả để nó thành của
  bạn; tự thêm một thẻ AI để giữ nó.
- Nội dung do model viết có thể sai. Hãy đọc trước khi dựa vào.

Trợ lý AI có thể xem trước và bắt đầu job bằng `multix_library_ai`, nhưng không bật được tính
năng hay nâng giới hạn.

## Tìm theo ý nghĩa

Ô tìm của danh sách file tìm theo **từ**: mọi từ bạn gõ phải có trong những gì đã biết về
file. Đây là mặc định, miễn phí, và không có gì rời khỏi máy chủ của bạn.

Tìm theo ý nghĩa tìm file theo nội dung, bằng ngôn ngữ nào cũng được: "a calm evening by the
sea" tìm ra bức ảnh bạn gắn thẻ `hoàng hôn, biển`. Tính năng này **tắt** cho tới khi bạn bật, và cần bật cả mô
tả bằng AI vì dùng chung cài đặt: nội dung được gửi, dự án được giữ lại, số file mỗi job và
ngân sách tháng.

**Trong Dashboard**, mở **Thư viện → Mô tả bằng AI** và chọn **Cho phép tìm theo ý nghĩa**.
Sau đó chọn **Chuẩn bị để tìm theo ý nghĩa**, xem trước rồi bắt đầu. Xong thì dùng **Thư viện
→ Tìm theo ý nghĩa**. Bằng CLI:

```bash
multix library ai settings --on --semantic-search on
multix library ai preview --work embed                 # miễn phí, không gửi gì
multix library ai start --work embed --max-usd 0.01
multix library search "buổi chiều yên bình bên bờ biển" --kind image
```

### Gửi gì và giữ gì

- Để chuẩn bị một file, các thông tin của file và, nếu bạn cho phép, prompt được gửi tới nhà
  cung cấp dưới dạng chữ, kèm mô tả và mọi thẻ. Bức ảnh không bao giờ được gửi cho việc này.
  File có mô tả dễ tìm nhất, nên hãy mô tả trước.
- Khi tìm, nội dung bạn gõ được gửi tới nhà cung cấp. Tìm lại đúng câu đó thì miễn phí và
  không gửi gì.
- Câu trả lời là các dãy số, lưu ngay trong thư viện của tài khoản bạn trên máy chủ, kèm tên
  model đã tạo ra chúng. Không dịch vụ nào khác nhận được, không tài khoản nào khác tìm được
  trong đó, và số của các model khác nhau không bao giờ được so với nhau.
- Khi bạn đổi tên, thẻ hoặc mô tả của file, job mới sẽ chuẩn bị lại file đó. Đổi model tìm
  kiếm thì mọi dãy số bị xóa và phải chuẩn bị lại file.
- Tắt tìm theo ý nghĩa hoặc tắt mô tả bằng AI, không còn cho phép `details` hay `prompt`, chạy
  `multix library ai clear`, chuyển file vào dự án được giữ lại (ở lần tìm kế tiếp) hay
  xóa hẳn file đều xóa các dãy số. File trong thùng rác không được tìm ra. Bản sao lưu không
  chứa các dãy số.

### Kết quả trả về

File có đủ các từ bạn gõ đứng trước, sau đó là file gần nghĩa nhất. Danh sách luôn có một kết
quả tốt nhất, kể cả khi không file nào phù hợp, nên hãy kiểm tra trước khi dùng. `score` chỉ để
xếp thứ tự trong một câu trả lời; đó không phải phần trăm và không so được giữa các lần tìm.

Khi không tìm theo ý nghĩa được, bạn nhận kết quả tìm theo từ kèm lý do: đang tắt, chưa có file
nào được chuẩn bị, chưa có key, không vừa ngân sách, không biết giá của model, hoặc nhà cung cấp
không trả lời. Khi đó `cost_usd` vẫn cho biết lần tìm tốn bao nhiêu; giá trị là `null` khi không
có phản hồi, vì nhà cung cấp có thể đã tính tiền. Mỗi lần tìm so sánh nhiều nhất 5.000 file mới nhất đã chuẩn bị và khớp bộ lọc;
`not_compared` đếm phần còn lại.

### Tốn bao nhiêu

Chuẩn bị file và tìm kiếm dùng chung giới hạn với mô tả, và xuất hiện trong
[mức sử dụng](/vi/guides/usage-and-budgets/) là `library-ai embed` và `library-ai search`. Trong
một lần thử với nội dung ngắn, chuẩn bị 113 file tốn 0,0006 USD và 60 lần tìm tốn 0,0001 USD với
`gemini-embedding-2` (đo tháng 12 năm 2026). Bản xem trước cho biết mức cao nhất với file của
bạn.

### File tương tự

**File tương tự** trên trang của file, `multix library similar <id>`, hoặc
`GET /api/v1/library/assets/{id}/similar` so sánh các file đã được chuẩn bị. Việc này miễn phí
và không gửi gì. Câu trả lời có hai danh sách không bao giờ trộn lẫn:

- `copies` có nội dung giống hệt nhau, theo checksum. Điều này là chắc chắn.
- `similar` là phỏng đoán từ những gì đã biết về file. Đừng bao giờ xóa file chỉ vì nó nằm
  trong danh sách này.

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

## Chia sẻ file bằng liên kết công khai

File của bạn là riêng tư. Để cho người không có tài khoản xem một vài file, hãy tạo
liên kết công khai: ai có liên kết đều xem và tải được những file đó, ngoài ra không
thấy gì khác.

**Trong Dashboard**, mở một file hoặc bộ sưu tập rồi chọn **Chia sẻ bằng liên kết**.
Hãy sao chép liên kết ngay: nó chỉ hiện một lần và server chỉ lưu mã băm của nó.
**Liên kết công khai** liệt kê những gì bạn đang chia sẻ và cho phép tắt liên kết.

```bash
multix library shares create med_… --expires 7d
multix library shares create --collection col_… --expires never --password-file ./password.txt
multix library shares                      # đang chia sẻ những gì; không bao giờ hiện liên kết
multix library shares revoke shr_…
```

`--password-file -` đọc mật khẩu từ standard input. Trong terminal và Dashboard, liên
kết hết hạn sau 7 ngày nếu bạn không chọn khác. Qua REST và MCP, liên kết không có
hạn trừ khi bạn gửi `expires_in_seconds` (60 giây đến 1 năm).

- **Người xem thấy** các file với tên, loại, dung lượng và độ dài, dưới tiêu đề bạn
  đặt. Họ không bao giờ thấy prompt, thiết lập, chi phí, tag, dự án hay id, cũng như
  bất kỳ địa chỉ nào của bucket: server kiểm tra liên kết và tự gửi file, lần nào cũng
  vậy. Ảnh, video và âm thanh mở ngay trên trang; file khác được tải xuống.
- **Liên kết hiển thị đúng những gì bạn đã chia sẻ**: phiên bản đó của file, hoặc các
  file mà bộ sưu tập có lúc ấy. `--follow` làm nó hiển thị cả thay đổi về sau: phiên
  bản hiện tại của file, hoặc file bạn thêm vào bộ sưu tập sau đó. Khi đó bộ sưu tập
  thông minh sẽ tự chia sẻ file mới.
- **Mật khẩu** có 8 đến 128 ký tự. Sau 10 lần nhập sai, liên kết không nhận mật khẩu
  nào trong 15 phút. Trình duyệt đã nhập đúng được mở trong 12 giờ.
- **Liên kết hết hạn hoặc bị thu hồi** ngừng hoạt động ngay, kể cả với người đang mở,
  và trả lời như một liên kết chưa từng tồn tại. Không phần nào nằm lại trong cache.
  Không thể bật lại; hãy tạo liên kết mới. Xóa một bộ sưu tập cũng kết thúc các liên
  kết của nó. Liên kết đã kết thúc còn trong danh sách 30 ngày.

Những điều liên kết không làm được:

- Nó không lấy lại được những gì người khác đã tải về.
- Nếu bucket của bạn có địa chỉ công khai (`public_base_url`), ai biết địa chỉ của một
  file ở đó đều mở được mà không cần liên kết, mật khẩu hay ngày hết hạn. multix báo
  điều này trước khi bạn chia sẻ và trong danh sách (`originals_public: true`). Với
  file cần được bảo vệ, hãy bỏ địa chỉ công khai hoặc dùng bucket không có địa chỉ đó.
- Liên kết chính là chìa khóa: ai được chuyển tiếp đều dùng được. Nó cũng nằm trong
  lịch sử trình duyệt và access log của proxy đặt trước server tự host.
- Người xem không có tài khoản hay vai trò, và không sửa được liên kết. Hãy thu hồi rồi
  tạo liên kết khác.

Một tài khoản có tối đa 500 liên kết đang hoạt động, và một liên kết giữ các file của
bộ sưu tập có tối đa 5.000 file. API key cần scope `library:share` để tạo hoặc thu hồi
liên kết; `library:write` không bao gồm quyền này. Trợ lý AI dùng
`multix_library_share`, và chỉ sau khi bạn tick
**Cho phép ứng dụng tạo cả liên kết công khai tới tệp trong thư viện của tôi**
lúc kết nối. Với ứng dụng đã kết nối từ trước, hãy ngắt kết nối trong Dashboard rồi
kết nối lại.

## Thùng rác và dọn dẹp

Không có gì trong thư viện tự bị xóa. Bạn chuyển file vào thùng rác, và chỉ bạn quyết
định có xóa hẳn file nào hay không.

### Chuyển file vào thùng rác và khôi phục

File trong thùng rác biến mất khỏi thư viện nhưng giữ nguyên id, các phiên bản, thông
tin và lịch sử, và vẫn nằm trong bucket. Khôi phục sẽ đưa đúng file đó trở lại.

**Trong Dashboard**, mở một file hoặc chọn nhiều file rồi chọn **Chuyển vào thùng
rác**. Trang **Thùng rác** liệt kê và khôi phục chúng.

```bash
multix library trash add med_… --dry-run   # chỉ xem những gì đang dùng tới file
multix library trash add med_…
multix library trash                       # trong thùng rác có gì
multix library trash restore med_…
```

Bạn chuyển được cả file đang được dùng: câu trả lời nêu các liên kết công khai và bộ
sưu tập của file, và số lần chạy đã đọc nó. Cho đến khi bạn khôi phục, các liên kết đó
không hiển thị file và lệnh không dùng được file. Nếu trong lúc đó file khác đã lấy
alias của nó, file trở lại mà không có alias (`alias_dropped`).

### Dọn bản nháp

Bản nháp là file do một lệnh tạo ra mà không ai đánh dấu, sắp xếp hay dùng tới trong
số ngày bạn chọn. File bạn đã loại cũng thành bản nháp sau chừng đó thời gian, trừ khi
nó được yêu thích, có alias hoặc nằm trong bộ sưu tập. **Không file nào là bản nháp cho
đến khi bạn chọn số ngày.**

**Trong Dashboard**, mở **Dọn dẹp**. Trong terminal, đặt quy tắc một lần, xem trước,
rồi dùng plan mà lệnh in ra:

```bash
multix library policies set default --draft-days 60
multix library cleanup                     # file nào, bao nhiêu, và file nào được giữ
multix library cleanup --plan pln_…        # chuyển đúng những file đó vào thùng rác
```

File được giữ lại khi có liên kết công khai hiển thị nó, có lần chạy đã đọc nó, một job
hoặc workflow có thể vẫn đang dùng nó, hoặc bucket của nó không được kết nối. Plan có
hiệu lực một giờ. Nếu bất kỳ điều gì làm căn cứ cho plan thay đổi, không file nào bị
chuyển và bạn nhận `plan_changed`.

### Quy tắc

| Quy tắc | Mặc định | Ý nghĩa |
|---|---|---|
| `trash_days` | 30 | Số ngày trong thùng rác trước khi bạn xóa được file mà không cần đồng ý thêm (`--skip-wait`). Hết hạn cũng không có gì tự xảy ra. |
| `draft_days` | không bao giờ | Số ngày không dùng để một file chưa đánh dấu thành bản nháp. |

`default` áp dụng cho mọi file mà dự án của nó không có quy tắc riêng:

```bash
multix library policies
multix library policies set prj_… --trash-days 90 --draft-days never
multix library policies reset prj_…
```

### Tìm file trùng và file bị mất

`multix library duplicates` gom các file có cùng nội dung, nhóm tốn chỗ nhất trước. Mỗi
bản có thể có tên, thẻ và lịch sử riêng, nên bạn chọn bản nào vào thùng rác. File không
rõ checksum chỉ được đếm (`unchecked`).

`multix library check --start` so sánh thư viện với bucket ở chế độ nền, còn
`multix library check` liệt kê các file mà bucket không còn. Việc này không thay đổi gì
trong bucket. File có lại trong bucket sẽ được lần kiểm tra sau nhận ra. Bucket không
phản hồi không bao giờ khiến file bị coi là mất.

### Xóa hẳn file

Thao tác này giải phóng dung lượng, và **không có cách nào lấy lại file**. Chỉ xóa được
những file bạn nêu rõ và đã nằm trong thùng rác, mỗi lần 20 file.

**Trong Dashboard**, chọn file trong **Thùng rác**, chọn **Xóa hẳn…**, đọc những gì sẽ
bị xóa rồi xác nhận. Trong terminal, bạn cần API key có scope `library:purge`; không
scope nào khác bao gồm quyền này:

```bash
multix library trash purge med_…               # xem trước; không xóa gì
multix library trash purge med_… --plan pln_…  # xóa đúng những gì đã xem
```

Mọi thứ được kiểm tra lại ngay trước khi xóa. Nếu một file không xóa được thì không file
nào bị xóa:

| `blockers` | Cần làm gì |
|---|---|
| `not_in_trash` | Chuyển file vào thùng rác trước. |
| `trash_window` | Đợi đến `kept_until`, hoặc dùng `--skip-wait`. |
| `shared` | Thu hồi liên kết công khai đang hiển thị file. |
| `in_use` | Một job, workflow hoặc liên kết tải lên gần đây có thể vẫn đang dùng file. Thử lại sau một giờ. |
| `shared_object` | Có thể một file khác được lưu ở cùng vị trí, hoặc file nằm ngoài các thư mục của tài khoản. File được giữ lại. |
| `storage_disconnected` | Kết nối bucket chứa file. |
| `object_changed` | Bucket có nội dung khác ở vị trí đó. multix không xóa thứ nó không lưu. |
| `purge_running` | File đang được xóa. |

- Các lần chạy đã dùng file vẫn nằm trong lịch sử mà không còn file đó, và các file được
  tạo từ nó vẫn còn.
- Nếu bucket ngừng phản hồi giữa chừng, phần còn lại ở lại thùng rác với trạng thái
  `failed`. File được khôi phục trong lúc server bị treo cũng là `failed` và được giữ lại.
  Không có gì tự thử lại: hãy xem trước lần nữa, hoặc khôi phục file. File
  được khôi phục với các phiên bản mà bucket còn giữ; các phiên bản khác hiện `missing`.
- Bản sao do chính bucket giữ, như phiên bản object hoặc bản sao lưu, không bị xóa. Hãy
  xóa chúng ở nhà cung cấp lưu trữ của bạn.
- Trợ lý AI không làm được việc này qua MCP. `multix_library_trash` có mọi thao tác khác
  trong phần này.

## Sao lưu thư viện

File media nằm trong bucket của bạn; những gì làm nên thư viện (tên, phiên bản, thư mục,
lịch sử) do server giữ. Bản sao lưu đã mã hóa của phần này khôi phục được ở đây hoặc
trên server khác với id giữ nguyên. Xem [Sao lưu thư viện](/vi/guides/library-backups/).

## Quyền truy cập

API key cần [scope](/vi/guides/rest-api/#scope) `library:read` để liệt kê và mở
file, `library:write` để tải lên, gắn
nhãn, sắp xếp file, dùng thùng rác, bắt đầu quét hoặc tạo và khôi phục
[bản sao lưu](/vi/guides/library-backups/), `library:share` để tạo
[liên kết công khai](#chia-sẻ-file-bằng-liên-kết-công-khai), `library:purge` để
[xóa hẳn file](#xóa-hẳn-file), và `library:ai` để
[để AI mô tả file](#để-ai-mô-tả-file) hoặc
[tìm theo ý nghĩa](#tìm-theo-ý-nghĩa) (thêm `usage:manage` để đổi những gì được gửi và
được chi). Dùng file của thư viện trong một lượt chạy cần
`jobs` và `library:read`. Tạo lại một file cần `library:read`, `library:write` và `jobs`.
Báo cáo chi phí và tình trạng cảnh báo cần `library:read` và `usage`. Các quyền
về thư viện và mức sử dụng không được chọn sẵn. Bạn có thể thêm chúng vào key
đang dùng trong mục **Khóa API** trên Dashboard. Mỗi tài khoản chỉ thấy file của mình.

## Tắt thư viện

Nếu bạn vận hành server, đặt `MULTIX_LIBRARY_ENABLED=false` rồi khởi động lại
(hoặc deploy lại) để tắt thư viện. Job, nơi lưu và mọi thứ khác hoạt động như
cũ, không file nào trong bucket bị động đến, và danh sách được giữ nguyên. Khi
bật lại, chạy lần quét ở trên để thêm file của các job đã chạy trong lúc tắt.
