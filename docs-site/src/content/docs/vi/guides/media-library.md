---
title: Thư viện media
description: Duyệt, tìm và sắp xếp mọi file mà tài khoản trên multix server đã tạo, mở bằng liên kết mới, và thêm file từ máy của bạn hoặc từ trước khi có thư viện. Dùng chính bucket R2 hoặc tương thích S3 của bạn.
---

Multix server ([bản hosted](/vi/guides/mcp-server/) hoặc
[tự host](/vi/guides/self-hosted-server/)) giữ danh sách các file mà job lưu vào
bucket của bạn, nên nhiều ngày sau bạn vẫn tìm lại được file mà không cần job id
hay liên kết cũ. File vẫn nằm trong bucket của bạn. Thư viện chỉ giữ thông tin
về file: tên, loại, dung lượng, thời điểm tạo, và được tạo bởi lệnh, nhà cung
cấp và model nào.

Thư viện không bao giờ lưu key của bucket, liên kết hay prompt.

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
  cấp và model đã tạo ra nó. Prompt và tên thư mục không được gửi.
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
| `used` | `known`: đã được mở hoặc tải xuống qua multix. `unknown`: chưa ghi nhận lần dùng nào. |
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
- **Mở lần cuối** được ghi khi file được mở hoặc tải xuống qua multix. File chưa có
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

## Quyền truy cập

API key cần [scope](/vi/guides/rest-api/#scope) `library:read` để liệt kê và mở
file, và `library:write` để tải lên, gắn
nhãn, sắp xếp file hoặc bắt đầu quét. Cả hai không được tick sẵn, và key tạo
trước đây không có: hãy tạo key mới. Mỗi tài khoản chỉ thấy file của mình.

## Tắt thư viện

Nếu bạn vận hành server, đặt `MULTIX_LIBRARY_ENABLED=false` rồi khởi động lại
(hoặc deploy lại) để tắt thư viện. Job, nơi lưu và mọi thứ khác hoạt động như
cũ, không file nào trong bucket bị động đến, và danh sách được giữ nguyên. Khi
bật lại, chạy lần quét ở trên để thêm file của các job đã chạy trong lúc tắt.
