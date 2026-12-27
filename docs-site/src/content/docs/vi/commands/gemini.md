---
title: Lệnh Gemini
description: Dùng Gemini để phân tích đa phương thức, extract tài liệu, tạo ảnh/video, speech và nhạc Lyria.
---

Lệnh Gemini cần `GEMINI_API_KEY`. Các key phụ `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, … được dùng khi một key hết quota; xem [Biến môi trường](/vi/reference/environment/#xoay-vòng-gemini-key). Chạy `multix gemini <command> --help` trước
khi tự động hóa workflow.

## Đánh giá bằng câu hỏi có cấu trúc

Dùng `gemini decide` khi cần giá trị và độ tin cậy để chương trình xử lý tiếp. Mỗi câu hỏi nhận cùng dữ liệu đầu vào gồm văn bản, ảnh, video, âm thanh hoặc PDF. Viết yêu cầu đầy đủ cho từng câu vì model không thấy câu trả lời của các câu khác.

```bash
multix gemini decide --files take.mp4 --questions '{"bag":{"type":"noul","instructions":"Có thấy người giao hàng đặt túi xuống không?"}}'
multix gemini decide --text "Ngoại cảnh lúc bình minh" --questions checks.json --output decisions.json
```

Truyền `--text`, `--files <paths...>` hoặc cả hai. Đặt các câu hỏi trong một object JSON trực tiếp hoặc tệp `.json` trên máy. [Decisions API](https://aistudio.google.com/docs/decisions-api) nhận từ 1 đến 1.000 câu hỏi trong giới hạn chung 262.144 token.

| Loại câu hỏi | Cách đọc kết quả |
|---|---|
| `noul` | Xác suất câu trả lời là có, từ 0 đến 1. Có thể giải thích hai lựa chọn qua `criteria.true_description` và `false_description`. |
| `choice` | Đặt mã và mô tả từng lựa chọn trong `criteria`. Xem cả lựa chọn đứng đầu lẫn xác suất từng nhãn. Thêm nhãn chưa rõ nếu có khả năng không nhãn nào đúng. |
| `score` | Trong `criteria`, mô tả từng mức từ thấp đến cao. Điểm kỳ vọng bắt đầu từ 0 và có thể là số lẻ. Kiểm tra phân bố xác suất trước khi quyết định. |

Mỗi câu trả lời có `confidence`. Khi độ tin cậy thấp, chuyển cho người duyệt. JSON có `model`, `answers`, `usage` và `costUsd` theo giá niêm yết. Chỉ token đầu vào bị tính phí. Xem `--estimate` trước khi đặt `--max-cost`. Model mặc định là `gemini-decision-2`. Nếu đổi sang `--model gemini-decision-1`, hãy kiểm tra lại ngưỡng quyết định. Ảnh, video và PDF mặc định dùng độ phân giải `medium`, có thể chọn `low` hoặc `high`.

Qua MCP, gọi `multix_decide` với object `questions` và `text` hoặc `files`. [REST API](/vi/guides/rest-api/) nhận `POST /api/v1/decisions` với tùy chọn và đầu vào của job. Xem [QA video](/vi/guides/video-analysis/) nếu cần lưu điểm theo đoạn và phiên bản tệp.

## Analyze, transcribe và extract

`analyze`, `transcribe` và `extract` mặc định dùng Gemini Helium (`gemini-helium`).
Để đổi model, truyền `--model` hoặc đặt `MULTIMODAL_MODEL`. Biến này được
ưu tiên hơn `GEMINI_MODEL`. Bạn cũng có thể chọn `gemini-4-carbon`,
`gemini-4-neon`, `gemini-4-hydrogen` hoặc `gemini-3.8-flash`.
Lệnh `multix doc convert` cũng mặc định dùng Helium và nhận `--model` để đổi model.

Truyền một hoặc nhiều file local bằng `--files`. Khi được hỗ trợ, chọn output
`text`, `json`, `csv` hoặc `markdown`. File lớn hơn 20 MB được stream từ ổ đĩa
lên Gemini Files API, vốn nhận file tối đa 2 GB (2.000.000.000 byte); file lớn
hơn sẽ bị từ chối trước khi upload. Thời gian chờ upload bằng thời gian gửi file
ở tốc độ 1 MB/s cộng thêm một phút (khoảng 35 phút cho file 2 GB). Với đường truyền
chậm hơn, đặt `MULTIX_UPLOAD_MIN_KBPS` bằng tốc độ cần cho phép, tính theo kilobyte
mỗi giây (ví dụ `500` cho 0,5 MB/s).

```bash
multix gemini analyze --files photo.jpg clip.mp4 --model gemini-4-neon --prompt "Describe the scene"
multix gemini transcribe --files interview.mp3 --format markdown
multix gemini transcribe --files interview.mp3 --model gemini-transcribe-1 --format json
multix gemini extract --files report.pdf --prompt "Extract tables as JSON" --format json
```

Để lấy mốc thời gian của từng từ, chọn [Gemini Transcribe 1](https://aistudio.google.com/docs/models/gemini-transcribe-1)
và truyền `--format json`. Mỗi kết quả thành công có bản chép lời trong
`response` và mảng `words` gồm `word`, `startOffset`, `endOffset`. Các định dạng
khác hiển thị mốc thời gian theo đoạn nếu có. Transcribe 1 chỉ nhận bản ghi âm
dài tối đa 8 giờ mỗi file và từ chối video hoặc `--prompt` tùy chỉnh. Hãy dùng
Helium cho hai trường hợp đó. CLI chờ tối đa 10 phút cho mỗi yêu cầu chép lời
đồng bộ với Transcribe 1, chưa tính thời gian tải file lên.

Dùng `-` làm tên file để đọc dữ liệu pipe qua stdin. Định dạng được nhận diện từ
nội dung (các định dạng ảnh, audio, video, PDF và text UTF-8 phổ biến). Khi
không nhận diện được, lệnh dừng lại và yêu cầu `--stdin-ext`. `-` chỉ được xuất
hiện một lần, có thể dùng cùng file khác, và kết quả gắn nhãn `<stdin>`. Dữ liệu
pipe tối đa 2 GB. Dữ liệu được chép vào một file tạm riêng tư, bị xóa khi lệnh
kết thúc hoặc bị ngắt bằng Ctrl+C; nếu process bị kill cứng, file có thể còn lại
trong thư mục temp của hệ thống. Nếu stdin không có dữ liệu, một gợi ý được in ra
sau hai giây. Trên Windows PowerShell 5.1, pipe dữ liệu nhị phân giữa các chương
trình sẽ làm hỏng dữ liệu; hãy dùng PowerShell 7.4+, cmd hoặc Git Bash.

```bash
cat screenshot.png | multix gemini analyze --files - --prompt "What is shown?"
curl -s https://example.com/talk.mp3 | multix gemini transcribe --files - --stdin-ext mp3
```

## Ảnh

`generate` và `image-to-image` (viết tắt là `i2i`) mặc định dùng Nano Banana 3
(`gemini-nano-banana-3`). Để đổi model cho một lần chạy, truyền `--model`.
Để đặt mặc định, dùng `IMAGE_GEN_MODEL` hoặc `GEMINI_IMAGE_GEN_MODEL` theo thứ
tự ưu tiên đó. Các lựa chọn khác gồm `gemini-3.1-flash-image` (Nano Banana 2),
`gemini-3.1-flash-lite-image` và `gemini-3-pro-image`. Cả hai lệnh đều từ chối
các model Imagen đã ngừng hoạt động.

```bash
multix gemini generate --prompt "A mountain lake" --aspect-ratio 16:9 --size 8K
multix gemini i2i --prompt "Make it watercolor" --ref ./photo.jpg --ref ./style.png --size 2K
```

- Nano Banana 3 hỗ trợ `--size 1K` (mặc định), `2K`, `4K` và `8K`. Chỉ model
  này nhận `8K`. Nano Banana 2.1 (`gemini-nano-banana-2.1`) hỗ trợ tối đa
  `4K`. CLI chờ tối đa 5 phút cho mỗi yêu cầu `4K` hoặc `8K`.
- `generate` mặc định tạo ảnh vuông `1:1`. Khi chỉnh ảnh, lệnh giữ tỷ lệ ảnh
  gốc trừ khi bạn truyền `--aspect-ratio`. Lặp `--ref` để kết hợp nhiều ảnh.
  Nano Banana 3 hỗ trợ `21:9` và các tỷ lệ toàn cảnh `1:4`, `4:1`, `1:8`, `8:1`.
  Ở mức `8K`, ảnh `1:1` có kích thước 8192 × 8192 pixel, còn ảnh `16:9` là
  10880 × 6120 pixel. Xem [bảng kích thước của Google](https://aistudio.google.com/docs/image-generation?generate-content=true#aspect-ratios-and-image-size)
  để tra các tỷ lệ khác.
- `--output` chép ảnh đầu tiên đến đường dẫn bạn chọn. Với `generate --num-images`
  (1–4), multix gửi từng yêu cầu một. Nếu lần sau gặp lỗi, multix giữ các ảnh
  đã lưu và gợi ý lệnh để tạo đủ số còn thiếu.

## Video

`generate-video` và `image-to-video` (viết tắt là `i2v`) mặc định dùng
[Gemini Omni 1.2 Flash](https://aistudio.google.com/docs/omni)
(`gemini-omni-1.2-flash`) qua Interactions API. Để đổi model, truyền
`--model` hoặc đặt `VIDEO_GEN_MODEL`. Tạo video cần key đã bật thanh toán.

```bash
multix gemini generate-video --prompt "Ocean waves" --resolution 1080p --duration 15
multix gemini generate-video --prompt "A cat walks in" --reference-images ./first.png ./last.png
multix gemini i2v ./first-frame.png --prompt "camera pans left" --last-frame ./last-frame.png
```

- `--resolution` nhận `360p`, `720p` (mặc định), `1080p` hoặc `4k`.
  `--aspect-ratio` nhận `16:9` (mặc định) hoặc `9:16`.
- `--duration` mặc định là 10 giây. Khi tạo từ văn bản, một khung hình mở đầu
  hoặc 3–6 ảnh tham chiếu chủ thể, bạn có thể chọn từ 3 đến 15 giây, tính theo giây nguyên.
- Với `generate-video --reference-images`, một ảnh đặt khung hình đầu, hai ảnh
  đặt khung hình đầu và cuối, còn 3–6 ảnh làm mẫu cho chủ thể. Khi nội suy giữa
  hai khung hình, kể cả với `i2v --last-frame`, video dài từ 3 đến 10 giây.
- Mỗi request được lưu trữ và chạy nền. Interaction id được ghi vào
  `gemini_omni_<timestamp>-<random>.json` trong thư mục output trước khi bắt đầu
  polling. Khi thành công, stdout in `Generated video: <path>` và
  `Interaction ID: <id>`.
- `--no-wait` gửi request, in JSON `{interaction_id, status, session}` rồi
  thoát. `--wait-timeout <ms>` (mặc định 15 phút) là một deadline chung cho
  cả lần chạy đến khi video hoàn tất: upload, gửi request và polling đều trừ
  vào đó, và khi hết hạn thì không gửi request nào. Một request đã bắt đầu gửi
  vẫn có tối đa 2 phút, để job đã được chấp nhận (đã tính phí) không bao giờ
  mất id. Việc lưu video đã hoàn tất có ngân sách riêng (tối đa 5 phút chờ
  file sẵn sàng, rồi tối đa 10 phút để tải về).
- Video trả về inline chỉ được đọc tối đa bằng kích thước base64 của
  `MULTIX_MAX_DOWNLOAD_MB` cộng 64 MB cho JSON, và không quá 384 MB; video lớn
  hơn sẽ báo lỗi ngay kèm lệnh `video-status` để tiếp tục, thay vì bị tải lại
  ở mỗi lần polling.
- `--no-store` gửi một request đồng bộ mà Google không lưu lại: kết quả không
  thể chỉnh sửa, nối dài hay tiếp tục, và không dùng chung được với `--no-wait`.
- `--upload-timeout` đã ngừng hỗ trợ và bị bỏ qua; `--no-thumb` chỉ áp dụng
  cho Veo.

### Chỉnh sửa và nối dài

Chọn một interaction đã hoàn tất (`--interaction-id`) hoặc video trên máy
(`--video`) để tải lên Files API. Cả hai lệnh mặc định dùng
`gemini-omni-1.2-flash`, cho phép chọn model Omni bằng `--model` và nhận tối
đa sáu ảnh qua `--reference-images`.

- `edit-video` chỉnh sửa video dài tối đa 15 giây.
- `extend-video` dùng 10 giây cuối của video gốc làm ngữ cảnh, rồi nối thêm
  3–10 giây mỗi lượt (mặc định 10). Video trả về gồm cả đoạn gốc và dài tối
  đa 30 giây. Nếu video gốc dài 24 giây, hãy chọn `--duration 6` hoặc thấp hơn.

```bash
multix gemini edit-video --prompt "make it night time" --interaction-id <id>
multix gemini edit-video --prompt "add falling snow" --video ./clip.mp4 --reference-images ./snow.png
multix gemini extend-video --prompt "the camera follows the ball out the door" \
  --interaction-id <id> --duration 6
```

Nếu không truyền `--resolution` hoặc `--aspect-ratio`, kết quả giữ nguyên định
dạng của video nguồn. `extend-video --video` không nhận `--aspect-ratio` (API
từ chối tham số này khi nối dài); đoạn tiếp theo giữ khung hình của video
nguồn. Tại EEA, Thụy Sĩ và Vương quốc Anh, bạn chỉ có thể chỉnh sửa hoặc nối
dài video do model tạo qua `--interaction-id`. Video tự tải lên chưa được hỗ trợ.
Interaction đã lưu và file đã upload sẽ hết hạn (file trên Files API sau khoảng
48 giờ).

Với `--video`, request ghi rõ tác vụ (`edit` hoặc `extend`). Với
`--interaction-id`, API không nhận tác vụ, nên multix thêm `Edit this video:`
hoặc `Extend this video:` vào đầu prompt, trừ khi prompt đã có sẵn. Nếu không,
model tự đoán theo câu chữ: "the ball turns blue" gửi để nối dài lại bị hiểu
thành chỉnh sửa.

### Trạng thái, tiếp tục và hủy

```bash
multix gemini video-status <id>                      # bản tóm tắt JSON
multix gemini video-status <id> --download --output ./clip.mp4
multix gemini video-cancel <id>
```

`video-status` chỉ in JSON (hoặc đường dẫn đã lưu khi có `--download`) ra
stdout, không bao giờ in URI file hay dữ liệu media; tiến trình được ghi ra
stderr, nên có thể pipe kết quả sang `jq`. Lệnh trả mã thoát khác 0 khi
interaction thất bại, bị hủy hoặc chưa hoàn chỉnh. `--wait` poll cho đến khi
xong; `--download` lưu video đã hoàn tất. `video-cancel` đọc interaction trước
và để nguyên interaction đã kết thúc.

### Key và chi phí

Khi có nhiều key trong [nhóm xoay vòng](/vi/reference/environment/#xoay-vòng-gemini-key),
chỉ bước submit được xoay vòng, và chỉ khi bị giới hạn tốc độ. Key đã nhận
request được dùng cho polling và download, còn các lệnh tiếp nối dùng key thuộc
project đang giữ interaction. Lỗi mạng khi submit không được thử lại, vì video
có thể đã bắt đầu tạo và bị tính phí.

Multix ước tính chi phí từng phiên từ lượng token đã dùng theo
[bảng giá Omni 1.2 Flash của Google](https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash).
Giá mỗi triệu token là 12 USD cho video đầu ra, 9 USD cho văn bản và suy luận,
1,50 USD cho đầu vào. Riêng phần video 720p dài 10 giây tốn khoảng 0,70 USD.
Chi phí thực tế theo hóa đơn của Google.

### Chuyển từ Veo

Google đã ngừng Veo 3.0, các bản Veo 3.1 preview và `gemini-omni-flash-preview`.
Google tự chuyển yêu cầu dùng `gemini-omni-1.1-flash` sang
`gemini-omni-1.2-flash`. Xóa cấu hình model cũ để dùng mặc định mới.

```bash
# Giữ độ phân giải 1080p của quy trình Veo trước đây
multix gemini generate-video --prompt "Ocean waves" --resolution 1080p
```

Truyền rõ `--model veo-*` (hoặc `VIDEO_GEN_MODEL=veo-*`) vẫn chạy luồng Veo,
kèm cảnh báo ngừng hoạt động với các model preview. Veo hỗ trợ `720p` và
`1080p` (mặc định `1080p`); `--duration`, `--no-store` và `--no-wait` báo lỗi
khi dùng với Veo. Model không phải Omni hay Veo sẽ bị từ chối.

## Speech

Dùng `generate-speech` với `--text` hoặc `--prompt`; lặp `--speaker name:voice`
cho tối đa hai người nói.

```bash
multix gemini generate-speech --text "Welcome to multix." --voice Kore --output-format wav
```

Model TTS mặc định là `gemini-3.8-flash-lite-tts`. Các model khác được hỗ trợ:
`gemini-3.8-flash-tts`, `gemini-3.1-flash-tts-preview`,
`gemini-2.5-flash-preview-tts` và `gemini-2.5-pro-preview-tts` (ghi đè bằng
`--model` hoặc `GEMINI_TTS_MODEL`). Các model Gemini 3.8
(`gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts`) đọc text nguyên văn và
nhận hướng dẫn cách đọc qua `--style` thay vì chèn chỉ dẫn vào text:

```bash
multix gemini generate-speech --text "Welcome to multix." \
  --model gemini-3.8-flash-tts --voice Kore --style "cheerful and friendly"
```

`--style` yêu cầu model Gemini 3.8 TTS và sẽ bị từ chối với model cũ hơn.

## Music

`generate-music` tạo nhạc bằng Google Lyria qua Interactions API. Model mặc
định `lyria-3-clip-preview` trả về một đoạn MP3 dài 30 giây; `lyria-3.5` trả về
một bài hát hoàn chỉnh dài tới khoảng 3 phút, dạng MP3 hoặc WAV khi dùng
`--output-format wav`. `lyria-4` (chỉ tier trả phí) trả về một bài dài khoảng
45 giây đến 5 phút (điều chỉnh độ dài trong prompt), dạng MP3 hoặc WAV stereo
48 kHz. Ghi đè model mặc định bằng `--model` hoặc `GEMINI_MUSIC_MODEL`.

```bash
multix gemini generate-music --prompt "upbeat synthwave with a driving bassline"
multix gemini generate-music --model lyria-3.5 --output-format wav \
  --prompt "warm acoustic folk ballad, female vocals" --lyrics-file lyrics.txt
multix gemini generate-music --prompt "a soundtrack for this scene" --image scene.png
```

- `--lyrics` hoặc `--lyrics-file` (UTF-8, tối đa 64 KB) thêm lời bài hát vào
  prompt; các thẻ đoạn như `[Verse]`, `[Chorus]` và mốc thời gian như
  `[0:00 - 0:15] Intro` định hướng cấu trúc bài.
- `--image` (lặp lại được, tối đa 10 ảnh PNG, JPEG, WebP hoặc HEIC) định hướng
  cảm xúc của bài với `lyria-3-clip-preview` và `lyria-3.5`. `lyria-4` không
  nhận ảnh và từ chối `--image` trước khi gửi bất cứ thứ gì.
- Bài hát được lưu thành `gemini_music_<stamp>.mp3` (hoặc `.wav`). Lời hoặc cấu
  trúc bài mà model trả về được lưu cạnh đó thành `gemini_music_<stamp>.txt`.
- Lyria tính phí theo bài (US$0,04 cho một đoạn clip, US$0,08 cho một bài
  `lyria-3.5`, US$0,10 cho một bài hoặc một lượt chỉnh sửa `lyria-4`, không có
  free tier), nên `--estimate` và `--max-cost` dùng được. Key chưa bật billing
  sẽ nhận lỗi và không có gì được tạo.
- Request chạy dưới dạng background interaction có lưu trữ. ID của nó được in
  ra và ghi vào `gemini_lyria_<stamp>.json` trước khi lệnh bắt đầu poll chờ
  bài hát (`--wait-timeout`, mặc định 600000 ms). Nếu hết thời gian chờ hoặc
  lệnh bị ngắt, bài hát vẫn tiếp tục được tạo và đã bị tính phí: hãy lấy nó
  bằng lệnh `music-status` mà thông báo lỗi in ra, thay vì chạy lại
  `generate-music`. `--no-wait` in ID rồi thoát.
- Request gửi đi chỉ một lần: khi timeout hoặc mất kết nối trước khi nhận được
  ID, request không được gửi lại vì Google có thể đã tạo và tính phí bài hát;
  lỗi trả về là `UNKNOWN_REMOTE_STATE` và không retry được. Chỉ khi bị giới hạn
  tốc độ (rate limit) thì mới chuyển sang key `GEMINI_API_KEY_<n>` kế tiếp.

```bash
multix gemini generate-music --model lyria-3.5 --prompt "indie pop" --no-wait
multix gemini music-status <interaction-id>              # trạng thái JSON, không kèm audio
multix gemini music-status <interaction-id> --download --output song.mp3
```

`music-status <id>` chỉ gửi request GET và không bao giờ tạo hay tính phí bài
mới. `--wait` poll đến khi interaction kết thúc; `--download` chờ nếu cần rồi
lưu bài hát (cùng lời bài nếu có) và in đường dẫn. Lệnh tự tìm key có project
sở hữu interaction trong các key `GEMINI_API_KEY_<n>` đã cấu hình. Google chỉ
lưu interaction trong một thời gian giới hạn.

### Tham chiếu và chỉnh sửa với Lyria 4

```bash
multix gemini generate-music --model lyria-4 --prompt "upbeat funk, 2 minutes" \
  --audio groove.wav --audio-mode style
multix gemini generate-music --model lyria-4 --previous-interaction-id <id> \
  --prompt "Replace the drums in the second chorus with brushed snare"
```

- `--audio` nhận một file MP3 hoặc WAV chỉ có nhạc cụ, dài từ 3 giây đến khoảng
  5 phút (307 giây), không có tiếng hát, lời nói hay tiếng ngân nga (Google từ
  chối với `prohibited_content`). Độ dài được kiểm tra trước khi gửi (header
  WAV, hoặc `ffprobe` với MP3). File tối đa 20 MB được gửi inline; file lớn hơn
  đi qua Files API, nơi file chỉ được giữ 48 giờ.
- Google chọn cách dùng file tham chiếu dựa trên câu chữ trong prompt.
  `--audio-mode style` thêm một câu yêu cầu tạo bài mới theo phong cách của
  đoạn nhạc (Google lấy mẫu khoảng 30 giây); `--audio-mode arrange` yêu cầu
  xây dựng trực tiếp trên đoạn nhạc và giữ nguyên dòng thời gian của nó.
- `--previous-interaction-id <id>` chỉnh sửa một bài `lyria-4` đã hoàn tất
  trước đó (mô tả thay đổi trong `--prompt`): lệnh chạy trên key có project lưu
  bài đó, và mỗi lượt được tính phí như một bài mới. Google lưu interaction
  trong 55 ngày; một lượt trước có dùng file tải lên Files API sẽ không tiếp
  tục được sau khi file hết hạn, nên giữ file tham chiếu dưới 20 MB cho chuỗi
  chỉnh sửa dài. Lần chạy một lượt không thay đổi.

### Lyria RealTime (đã ngừng)

Google đã ngừng Lyria RealTime và Live Music API (`lyria-realtime-exp`) từ
ngày 2026-12-15 ([thông báo của Google](https://aistudio.google.com/docs/realtime-music-generation)).
`multix gemini music-live` chỉ được giữ lại để các script cũ nhận được câu trả
lời rõ ràng: lệnh từ chối trước khi đọc key hoặc mở kết nối, với `CONFIG_ERROR`
(mã thoát 3 khi dùng `--json`; hãy đổi sang lệnh khác, chạy lại không bao giờ giúp được). Hãy dùng
[`generate-music`](#music): `--model lyria-4` (cả bài, gói trả phí),
`--model lyria-3.5` (cả bài) hoặc `--model lyria-3-clip-preview` (clip 30 giây).
`lyria-realtime-exp` không còn là model đã xác minh, và `multix models` không bao
giờ đề xuất nó như một model chạy được.
