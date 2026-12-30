---
title: Thư viện prompt
description: Biến ảnh, video, audio và liên kết thành prompt tái tạo phong cách, lưu trong thư viện cục bộ có thể tìm kiếm.
---

`multix prompt` phân tích một tệp hoặc liên kết bằng Gemini và viết ra một
**công thức**: điều làm nên phong cách, một prompt không phụ thuộc model, prompt
riêng cho từng model, các `{biến}` để thay thế và các nhãn phân loại để tìm kiếm.
Công thức mô tả cách tạo lại phong cách tương tự, không phải chú thích ảnh.

```bash
multix prompt extract photo.jpg --save                  # image, video or audio file
multix prompt extract https://youtu.be/dQw4w9WgXcQ      # YouTube is read by Gemini itself
multix prompt extract https://x.com/user/status/123     # social or web page, needs ANYMD_API_KEY
multix prompt extract clip.mp4 --target gemini-omni-1.2-flash --output recipe.json
multix prompt save recipe.json --tag launch
multix prompt search neon portrait --modality image
multix prompt render prm_1a2b3c4d --var subject="a red bicycle"
```

## Trích xuất

`multix prompt extract <source>` cần `GEMINI_API_KEY` và in công thức dạng JSON
ra stdout (với `--json`, công thức nằm trong `data` của kết quả).

| Nguồn | Cách xử lý |
| --- | --- |
| Tệp ảnh, video hoặc audio | Gửi trực tiếp, trên 20 MB thì qua Files API |
| Liên kết YouTube | Truyền cho Gemini dưới dạng file URI |
| Liên kết `https` trỏ thẳng tới media | Tải về có giới hạn dung lượng (ảnh 20 MB, audio 50 MB, video 100 MB) |
| Trang mạng xã hội hoặc trang web | Đọc qua [AnyMD](https://anymd.cc) bằng `ANYMD_API_KEY`, rồi lấy media chính |

| Tùy chọn | Ý nghĩa |
| --- | --- |
| `--model <id>` | Mặc định `gemini-3.8-flash`; `gemini-3.5-flash-lite` rẻ hơn |
| `--target <model>` | Viết thêm prompt cho model này (lặp lại được; id từ `multix models`). Nếu bỏ qua, model được chọn theo loại media |
| `--language <code>` | Ngôn ngữ của phần mô tả (mặc định `en`) |
| `--save`, `--dir <dir>` | Lưu vào thư viện (mặc định `./prompts`) |
| `--output <path>` | Ghi thêm JSON của công thức ra tệp |
| `--estimate`, `--max-cost`, `--dry-run` | Ước tính giá hoặc xem trước mà không gửi |

`--estimate` hiển thị chi phí điển hình và mức trần: độ dài video hay audio chưa
biết trước nên mức trần là toàn bộ giới hạn đầu vào của model. Chưa tính credit
của AnyMD.

AnyMD tính credit riêng cho những trang nó đọc: 1 cho trang web hoặc bài X, 3 cho
tài liệu như PDF, 5 cho trang ảnh không có đuôi tệp media và 10 cho bài Facebook,
Instagram, Threads hoặc LinkedIn. Link YouTube và link media trực tiếp không dùng
AnyMD. Mỗi lần đọc tốn tối đa 10.

Trang, bài đăng và media là dữ liệu không đáng tin. Chữ trong đó được gửi cho
model như dữ liệu, yêu cầu không có công cụ nào, và prompt trích xuất không bao
giờ tự chạy. Việc trích xuất được yêu cầu bỏ danh tính người thật, logo và nhân
vật có bản quyền; hãy kiểm tra kết quả trước khi dùng.

## Kiểm tra

`multix prompt verify <id|recipe.json>` kiểm tra một công thức ảnh bằng cách
chạy thử: điền prompt, tạo ảnh bằng một model ảnh Gemini, rồi nhờ một model
Gemini đọc ảnh chấm xem phong cách giống đến đâu. Lệnh cần `GEMINI_API_KEY` và
gửi hai yêu cầu tính phí.

```bash
multix prompt verify prm_1a2b3c4d --reference photo.jpg
multix prompt verify recipe.json --var subject="a red bicycle" --json
```

Media gốc của công thức không được lưu, nên khi không có `--reference`, ảnh được
so với chính các trường phong cách của công thức. Báo cáo gồm điểm tổng (0-100),
điểm từng khía cạnh phong cách (bố cục, ánh sáng, bảng màu, chất liệu, máy ảnh,
không khí), các điểm khác biệt và một prompt đề xuất. Đề xuất chỉ được in ra,
không tự lưu hay chạy. Ảnh tạo ra được lưu vào thư mục đầu ra.

| Tùy chọn | Ý nghĩa |
| --- | --- |
| `--reference <source>` | File ảnh (tối đa 10 MB) hoặc link ảnh `https` trực tiếp |
| `--var <name=value>` | Giá trị của một biến (lặp lại được) |
| `--model <id>` | Model ảnh Gemini |
| `--judge-model <id>` | Model so sánh; mặc định `gemini-3.8-flash` |
| `--aspect-ratio <ratio>` | Tỷ lệ ảnh tạo ra (mặc định `1:1`) |
| `--dir`, `--remote`, `--url` | Nơi đọc mục |
| `--estimate`, `--max-cost`, `--dry-run` | Báo giá hoặc xem trước mà không gửi |

Chỉ công thức ảnh được kiểm tra; công thức video, âm thanh và loại khác bị từ
chối. `--estimate` tính cả hai yêu cầu. Giá ảnh chỉ là ước tính, không phải mức
trần, nên `--max-cost` cần `--cost-policy estimate`. Khi chạy trên server, công
thức được đưa vào `inputs.recipe` và, nếu có, ảnh mẫu vào `inputs.reference`.

## Thư viện

Mỗi mục là `<id>.json` kèm bản đọc được `<id>.md` trong thư mục thư viện. Media
gốc không được sao chép, chỉ lưu liên kết và mã băm.

| Lệnh | Chức năng |
| --- | --- |
| `prompt list` | Liệt kê, mới nhất trước |
| `prompt search <từ...>` | Các mục chứa đủ mọi từ |
| `prompt show <id>` | Xem một mục (chỉ cần tiền tố id duy nhất) |
| `prompt save <file>` | Lưu JSON công thức; hoặc `--title` và `--prompt` cho prompt tự viết |
| `prompt edit <id>` | Sửa tiêu đề, prompt, thẻ, nhãn, hoặc thay bằng `--from <file>` |
| `prompt rm <id>` | Xóa |
| `prompt render <id>` | Điền `{biến}` bằng `--var ten=giatri`; `--target` chọn prompt của model |

`list` và `search` lọc bằng `--kind`, `--modality`, `--style`, `--use-case`,
`--technique`, `--mood`, `--model`, `--tag`, `--platform`, `--limit` và
`--offset`.

Máy chủ multix cũng giữ một [thư viện prompt theo tài khoản](/vi/guides/prompt-library/).

## Thư viện trên server

Với `--remote` (hoặc `--url <origin>`), các lệnh `list`, `search`, `show`, `save`, `edit`, `rm`, `render` và `extract --save` làm việc với thư viện của bạn trên multix server. Cần `MULTIX_API_KEY` có quyền `library:read` hoặc `library:write`; mục trên server được gọi bằng id đầy đủ. `multix prompt save --remote --job <job id>` lưu kết quả của một job trích xuất đã chạy xong trên server.
