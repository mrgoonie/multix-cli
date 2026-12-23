---
title: Lệnh VieNeu
description: Text-to-speech tiếng Việt trên VieNeu Cloud API v4 bản hosted (stream pcm/ulaw, job bất đồng bộ tiếp tục được, giọng v4) hoặc trên server VieNeu-TTS v3 Turbo của bạn.
---

Mặc định, lệnh VieNeu dùng [VieNeu Cloud API](https://docs.vieneu.io/docs/cloud-api/overview/)
bản hosted (`https://api.vieneu.io/api/v1`, engine v4) và cần `VIENEU_API_KEY`.
Tạo key ở trang Developer của ứng dụng web VieNeu (xem
[quickstart](https://docs.vieneu.io/docs/cloud-api/quickstart/)); key cần một
gói token đang hoạt động. Key `vn_test_` dùng như key thật `vn_sk_` nhưng giới
hạn mỗi request 100 từ. Kiểm tra CLI đã cài trước khi tự động hóa:
`multix vieneu <command> --help`.

`--mode cloud` (mặc định) là API hosted này, và mọi phần trước
[Server của bạn](#server-của-bạn---mode-local) nói về nó. `--mode local` dùng
server VieNeu-TTS v3 Turbo do bạn tự chạy, không cần key VieNeu Cloud.

## Text-to-speech

```bash
multix vieneu tts --text "Xin chào Việt Nam" --voice "Ngọc Lan" --output out.mp3
multix vieneu tts --text "Xin chào" --voice ngoc-lan --format wav --output out.wav
multix vieneu tts --text "Xin chào [cười]" --voice clone_<id> --output custom.mp3
```

Truyền văn bản bằng `--text` (bí danh `--prompt`) hoặc `--text-file` (UTF-8,
tối đa 1 MiB); VieNeu nhận tối đa 50.000 ký tự mỗi request. Âm thanh được lưu
thành `vieneu_tts_<stamp>.<ext>` trong thư mục output và chép sang `--output`
nếu có. File được kiểm tra trước khi lệnh báo thành công: các byte đầu và
Content-Type phải khớp `--format`; câu trả lời 200 mà không phải âm thanh đó
sẽ báo lỗi và giữ lại byte để kiểm tra.

| Tùy chọn | Giá trị |
| --- | --- |
| `--voice` | Id giọng v4 (`ngoc-lan`) hoặc tên hiển thị (`Ngọc Lan`) từ `multix vieneu voices list`, hoặc giọng `clone_…` của bạn. Không truyền thì VieNeu dùng giọng mặc định. |
| `--format` | `mp3` (mặc định), `wav`, `opus`, `pcm`, `ulaw`. `--output` phải có đuôi khớp. |
| `--sample-rate` | 8000, 16000, 22050, 24000, 44100 hoặc 48000. `opus` luôn 48000, `ulaw` luôn 8000; `pcm` mặc định 24000. |
| `--speed` | Từ 0.5 đến 3. |
| `--engine` | Chỉ `v4`. VieNeu đã ngừng `v3` trên cloud API từ 2026-09-24. |
| `--ai-refine` | Bước xử lý văn bản bằng AI của VieNeu (công thức, từ viết tắt, tiếng Anh xen kẽ), tính thêm phí. Mặc định tắt. |
| `--no-pronunciation` | Đọc văn bản đúng như gửi, không áp dụng từ điển phát âm đã lưu trong tài khoản VieNeu. |

File `pcm` và `ulaw` không có header. Kết quả ghi lại sample rate
(`sample_rate_hz`, lấy từ `X-Sample-Rate` của VieNeu) và `encoding` (16-bit
little-endian mono, hoặc G.711 mu-law mono) mà trình phát cần để đọc chúng.

v4 đọc được năm thẻ cảm xúc nội dòng: `[cười]` (hoặc `[chuckle]`, `[cuoi]`),
`[thở dài]` (`[sigh]`, `[tho dai]`), `[hắng giọng]` (`[clear throat]`,
`[hang giong]`), `[ừm]` (`[uhm]`, `[um]`) và `[shh]`. Một con số trong ngoặc
vuông là khoảng nghỉ tối đa 10 giây: `[0.5]`, `[2]`, `[1,5]`, `[1.5s]`,
`[2 giây]`. Mọi `[thẻ]` khác bị v4 xóa khỏi văn bản, nên multix cảnh báo khi
văn bản có thẻ như vậy. v4 không có kiểu đọc: các
trường `emotion` và `instructions` cũ không có tác dụng, và multix không gửi
chúng.

Request đồng bộ chỉ gửi một lần và không thử lại, vì request thứ hai là một
lần tạo âm thanh có tính phí khác. Nếu kết nối đứt sau khi VieNeu có thể đã
nhận request, lệnh báo `UNKNOWN_REMOTE_STATE`; hãy kiểm tra mức sử dụng trước
khi gửi lại.

## Streaming

```bash
multix vieneu tts --text "Xin chào" --voice ngoc-lan --stream --output live.pcm
multix vieneu tts --text "Xin chào" --stream audio --format ulaw --output line.ulaw
```

`--stream` ghi âm thanh trong lúc đang tạo. Chỉ `pcm` (mặc định khi có
`--stream`) và `ulaw` stream được: VieNeu mã hóa từng đoạn riêng, nên các đoạn
mp3, wav hay opus nối lại sẽ không thành một file phát được.

- `--stream sse` (mặc định) đọc Server-Sent Events của VieNeu và chỉ giữ file
  sau `speech.audio.done`, bằng chứng âm thanh đã đủ. `speech.audio.error`,
  hoặc stream kết thúc trước `done`, làm lệnh thất bại và xóa file dở (VieNeu
  hoàn tiền cho stream như vậy).
- `--stream audio` đọc byte thô dạng chunked. Không có dấu kết thúc, nên kết
  quả ghi `completion_proven: false` kèm cảnh báo.

## Văn bản dài: job bất đồng bộ

```bash
multix vieneu tts --text-file article.txt --voice "Ngọc Lan" --async --wait --output article
multix vieneu tts --text-file chapter.txt --voice ngoc-lan --async
multix vieneu job status <jobId> --wait --output chapter
multix vieneu job status <jobId1> <jobId2> <jobId3>
```

`--async` gửi một job (`POST /v1/tts`) thay vì giữ một kết nối mở. Không có
`--wait` thì lệnh in id của job và lệnh để tiếp tục, trong cùng shell hoặc
một lần chạy sau. `--wait` hỏi trạng thái đến khi job xong hoặc lỗi
(`--wait-timeout`, mặc định 30 phút) rồi tải âm thanh về. Khi âm thanh đó đã có
trong cache, VieNeu trả `completed` ngay (vẫn tính phí) và âm thanh được tải
về không cần hỏi lại. Route job không cho chọn định dạng, nên `--format` và `--sample-rate` bị
từ chối khi dùng `--async`; âm thanh được lưu theo định dạng VieNeu trả về
(kiểm tra từ byte), và `--output` nhận đuôi của định dạng đó: `--output article`
thành `article.wav` với job WAV, còn `--output` có đuôi khác sẽ được đổi tên kèm
cảnh báo. URL tải có chữ ký không bao giờ được in ra.

`job status` nhận tối đa 50 id. Nhiều id được hỏi bằng một request gộp; id
không tồn tại hoặc thuộc tài khoản khác được liệt kê là missing.

### Thử lại mà không bị tính phí hai lần

VieNeu tính phí job khi tạo, trước khi trả lời. Mỗi lần gửi `--async` mang một
`Idempotency-Key`, và mọi lần thử lại gửi cùng key với cùng body. Kết nối bị
reset, timeout, trang lỗi 5xx của edge, `409 IDEMPOTENCY_IN_FLIGHT` (chờ theo
`Retry-After`), rate limit ngắn và câu trả lời thành công nhưng không đọc được
đều được thử lại vài lần; khi đó VieNeu trả về job đầu tiên thay vì tính phí
lần nữa. `422 IDEMPOTENCY_KEY_REUSED` và các lỗi
4xx khác không được thử lại.

Nếu hết lượt thử mà chưa có câu trả lời rõ ràng, hoặc một lần thử sau lần
không rõ bị lỗi, lệnh báo `UNKNOWN_REMOTE_STATE` kèm key. Gửi lại cùng văn bản và tùy chọn với
`--idempotency-key <key>` trong vòng 24 giờ để lấy lại job đó mà không bị tính
phí lần hai.

## Giọng

```bash
multix vieneu voices list
multix vieneu voices list --search "ngoc" --region south --json
multix vieneu voices list --kind cloned
```

Liệt kê danh mục v4 với id, tên, giới tính, vùng miền, loại (`catalog` hoặc
`cloned`) và engine. Danh sách không cần key; khi đặt `VIENEU_API_KEY` thì có
thêm các giọng clone của bạn. `--search` bỏ qua dấu tiếng Việt. Id giọng thuộc
về một engine: id giọng từ server v3 tự host, hoặc id cũ dạng `vieneu-…`,
không phải giọng v4 và VieNeu trả `400`.

Giọng clone được tạo trong Studio web của VieNeu
([vieneu.io/#/clone](https://vieneu.io/#/clone)); API không có route đăng ký
giọng (server của bạn thì có: xem [Clone giọng](#clone-giọng)). Sau đó id `clone_…` dùng được trên mọi route `tts`.

## Trạng thái và số dư

```bash
multix vieneu status
multix vieneu status --json
```

Hiển thị các engine VieNeu đang cung cấp cùng tính năng, sample rate và hệ số
tính phí (`GET /v1/engines`), và khi đặt `VIENEU_API_KEY` thì hiển thị số token
key có thể dùng (`GET /v1/balance`). Cả hai lệnh gọi đều không tính phí.

## Chi phí

VieNeu tính token của gói theo số ký tự gửi lên (tối thiểu 50 mỗi request),
nhân với hệ số engine và hệ số chung mà `multix vieneu status` hiển thị.
VieNeu không công bố giá USD cho mỗi ký tự, nên `--estimate` báo `unknown` và
`--max-cost` từ chối `vieneu tts`. Lệnh thành công ghi lại `tokens_charged` và
`tokens_remaining` của chính VieNeu khi VieNeu gửi chúng.

## Lỗi

| Mã | Ý nghĩa |
| --- | --- |
| `400` | Giọng không tồn tại, giọng của engine khác, định dạng hoặc sample rate không hỗ trợ, hoặc văn bản quá giới hạn. |
| `401` | `VIENEU_API_KEY` thiếu, sai định dạng hoặc đã bị thu hồi. |
| `403` | Không có gói token đang hoạt động, hết token hoặc hết hạn, hoặc gói không có tính năng đó. |
| `429` | Rate limit hoặc hạn mức token ngày/tuần (có `Retry-After`), hoặc proxy edge giới hạn địa chỉ IP của bạn (không có `Retry-After`). |
| `5xx` | Lỗi server hoặc worker của VieNeu; thử lại sau ít phút. |

Thông báo lỗi trích thông điệp, mã lỗi và request id của VieNeu, không bao giờ
chứa văn bản hay key.

## Server của bạn (`--mode local`)

`--mode local` dùng một server
[VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS) v3 Turbo do bạn tự chạy.
Đây là một backend riêng, có giọng riêng, địa chỉ riêng và key riêng (không bắt
buộc). multix không bao giờ tự chuyển từ chế độ này sang chế độ kia, và không
bao giờ gửi `VIENEU_API_KEY` tới server của bạn.

### Chạy server

multix không cài và không khởi động server. Từ bản clone của repo VieNeu-TTS,
chọn một cách:

```bash
uv run python -m apps.openai_speech                              # GPU nếu có CUDA, không thì CPU
docker compose -f docker/docker-compose.yml --profile api-cpu up # ONNX Runtime trên CPU
docker compose -f docker/docker-compose.yml --profile api-gpu up # PyTorch trên GPU NVIDIA (CUDA)
```

| | CPU (ONNX) | GPU (CUDA) |
| --- | --- | --- |
| Số stream cùng lúc, mặc định | 1 (2 với `VIENEU_PRECISION=int8`, cần CPU có VNNI) | 16 |
| Tốc độ upstream đo được | 0,55 đến 0,61 giây cho mỗi giây âm thanh trên máy bàn 6 nhân | nhanh hơn thời gian thực với 16 stream trên RTX 3060 |

Server lắng nghe ở `http://127.0.0.1:8000` sau khi nạp xong trọng số. Lần chạy
đầu phải tải trọng số nên có thể mất vài phút; trước đó multix báo không kết nối
được. [Hướng dẫn streaming](https://github.com/pnnbao97/VieNeu-TTS/blob/main/docs/streaming.md)
của upstream liệt kê các thiết lập của chính server.

```bash
export VIENEU_LOCAL_BASE_URL=http://127.0.0.1:8000/v1   # đây là giá trị mặc định
multix vieneu status --mode local
multix vieneu voices list --mode local --json
multix vieneu tts --mode local --text "Xin chào từ server riêng" --voice "Mai Anh" --output speech.wav
multix vieneu tts --mode local --text "Xin chào" --format pcm --sample-rate 24000
```

`status --mode local` đọc `/health`, danh sách model và danh sách giọng, và báo
lỗi khi server tắt, từ chối key hoặc báo engine đã chết. `multix check` cũng báo
tình trạng server khi một trong hai biến của nó được đặt.

### Tùy chọn local

| Tùy chọn | Giá trị |
| --- | --- |
| `--voice` | Một giọng của server đó. Không truyền thì server dùng giọng mặc định. Id giọng v4 không có ở đây. |
| `--format` | `wav` (mặc định) hoặc `pcm` (16-bit little-endian mono, không header). |
| `--sample-rate` | 48000 (mặc định), 24000, 16000 hoặc 8000. |
| `--temperature`, `--top-k`, `--top-p`, `--repetition-penalty` | Lấy mẫu: 0 đến 2, 1 đến 1024, trên 0 đến 1, 1 đến 2. |
| `--max-chars` | Độ dài tối đa của mỗi đoạn khi chia văn bản, 64 đến 512. |
| `--stream` | `sse` (mặc định) hoặc `audio`. |
| `--wait-timeout` | Giới hạn thời gian cho cả lần chạy, tính bằng mili giây, mặc định 30 phút. |

Mỗi request nhận tối đa 20.000 ký tự. `--speed` bị từ chối vì server nhận nhưng
bỏ qua nó. Các tùy chọn chỉ có ở bản hosted (`--engine`, `--ai-refine`,
`--no-pronunciation`, `--async`, `--wait`, `--idempotency-key`) cũng bị từ chối.
Server luôn nạp v3 Turbo dù request ghi model nào, nên multix không có tùy chọn
model ở đây; v3 Nano không được hỗ trợ.

Server luôn stream. Mặc định multix đọc SSE và chỉ giữ file sau
`speech.audio.done`, đồng thời kiểm tra đã nhận đủ mọi mẫu. Với
`--stream audio`, kết nối đứt vẫn làm lệnh thất bại, nhưng không có dấu kết thúc
nên kết quả ghi `completion_proven: false`. Lệnh thất bại không để lại file.
File WAV được ghi với độ dài thật, nên trình phát nào cũng tua được.

### Clone giọng

```bash
multix vieneu voices clone --mode local --name "My Voice" --file reference.wav
multix vieneu tts --mode local --text "Giọng vừa thêm" --voice "My Voice"
```

Dùng 3 đến 8 giây giọng của một người, khi người đó đã đồng ý: wav, mp3, flac,
ogg hoặc m4a, tối đa 20 MB. Server lọc tiếng ồn nền trước, trừ khi bạn truyền
`--no-denoise`. `--name` và `--description` (không bắt buộc) nhận 1 đến 64 chữ
cái, chữ số, dấu cách, `.`, `-` hoặc `_`. Tên của giọng có sẵn bị từ chối; dùng
lại tên của chính bạn sẽ thay giọng clone đó.

Server **chỉ giữ giọng clone trong bộ nhớ** và không có route xóa. Khởi động lại
là mất, nên hãy giữ các đoạn mẫu và chạy lại `voices clone` sau mỗi lần khởi
động.

### Key và server ở máy khác

Nếu server được chạy kèm key (biến `VIENEU_API_KEY` của chính nó), đặt giá trị
đó vào `VIENEU_LOCAL_API_KEY` phía multix. Biến của server trùng tên với key
VieNeu Cloud của multix: hãy chạy server từ một shell không chứa key cloud, nếu
không server sẽ lấy nó làm key của mình. Các profile Docker mở cổng 8000 trên
mọi giao diện mạng, nên hãy đặt key cho chúng. `http://` chỉ được chấp nhận với
`localhost`, `127.0.0.1` và `[::1]`. Muốn dùng server ở máy khác, hãy đặt key
cho nó, đặt nó sau reverse proxy có HTTPS và dùng địa chỉ đó:

```bash
export VIENEU_LOCAL_BASE_URL=https://tts.example.com/v1
export VIENEU_LOCAL_API_KEY=your-server-key
```

Cho proxy chuyển cả `/health` lẫn `/v1/`, và tắt đệm phản hồi để âm thanh được
stream.

`--mode local` chỉ có trong CLI. MCP server từ xa luôn dùng API hosted và không
có `voices clone`, nên người gọi từ xa không thể khiến nó truy cập một địa chỉ
trong mạng của bạn.

### Lỗi local

| Mã | Ý nghĩa |
| --- | --- |
| không kết nối được | Server chưa chạy hoặc còn đang nạp. |
| `400` | Giọng không tồn tại (giọng clone mất sau khi khởi động lại), hoặc giá trị không hỗ trợ. |
| `401` | `VIENEU_LOCAL_API_KEY` thiếu hoặc sai. |
| `409` / `413` | Tên clone trùng giọng có sẵn / đoạn mẫu vượt 20 MB. |
| `429` | Mọi slot stream và hàng đợi đều đầy. multix chờ theo `Retry-After` và thử tối đa 5 lần. |
| `503` | Engine đã chết và không tự hồi phục: hãy khởi động lại server. |

## Cấu hình

| Biến | Công dụng |
| --- | --- |
| `VIENEU_API_KEY` | Key VieNeu Cloud API (`vn_sk_…` hoặc `vn_test_…`). |
| `VIENEU_CLOUD_BASE_URL` | Ghi đè API root cho mock hoặc proxy (mặc định `https://api.vieneu.io/api/v1`). Theo cùng quy tắc tin cậy như các thiết lập `*_BASE_URL` khác. |
| `VIENEU_LOCAL_BASE_URL` | Server của bạn, chỉ dùng với `--mode local` (mặc định `http://127.0.0.1:8000/v1`). Cùng quy tắc tin cậy. |
| `VIENEU_LOCAL_API_KEY` | Key mà server đó được chạy kèm, nếu có. |
