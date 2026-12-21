# Live test: Meta Muse Image 2 and Muse Video 2

Date: 2026-12-17. Branch tested: `origin/dev` (multix 1.34.0-beta), provider added in #685.

## Kết quả chính

Cả hai model đều chạy được. Tổng chi phí khoảng **$0.66** theo giá niêm yết: ảnh $0.01, 2 video × $0.32, thêm 1 ảnh kiểm tra bản sửa $0.01. Meta không trả về chi phí thực tế, nên `actual_usd` là `null`.

Test tìm ra 2 lỗi, đã ghi vào issue [#689](https://github.com/mrgoonie/multix-cli/issues/689) và sửa trong PR [#690](https://github.com/mrgoonie/multix-cli/pull/690) (base `dev`, Auto-fix đang bật).

## Cách cấp key

Key được lưu bằng `ak secrets set META_API_KEY`. Mỗi lần chạy, `ak secrets run` đưa key vào biến môi trường của tiến trình multix, nên giá trị không nằm trong `.env`, lịch sử shell hay log.

```bash
ak secrets run --env META_API_KEY=META_API_KEY \
  --exec /Users/duynguyen/.nvm/versions/node/v24.19.0/bin/node -- dist/cli.js meta ...
```

Lệnh `ak secrets grant` chạy từ terminal của agent bị từ chối. Chạy từ terminal của người dùng thì báo thiếu `--agent`. Cách dùng được: agent chạy `ak secrets run` để tạo yêu cầu, rồi người dùng duyệt bằng `ak secrets approve`.

## Các lệnh đã chạy

| Lệnh | Kết quả | Chi phí |
|---|---|---|
| `meta models --json` | Trả về muse-image-2.0, muse-video-2.0, sam-3.1, muse-voice-transcribe-1.0, muse-image-1.0 | $0 |
| `meta image ... --dry-run --json` | Request đúng tới `POST /v1/images/generations` | $0 |
| `meta image "a red apple on a wooden table..." --size 1024x1024 --no-webp --output apple.png --max-cost 0.03` | 1024×1024, mất khoảng 6 s. Nhận WebP dưới tên `.png` (lỗi 1) | $0.01 |
| `meta video "a red apple rolls..." --duration 4 --ratio 16:9 --max-cost 0.4` | 1280×720, h264 + aac, 4.0 s, 24 fps, mất khoảng 32 s | $0.32 |
| `meta video "@Image1 the apple slowly rotates..." --ref-image apple.png --duration 4 --ratio 1:1 --max-cost 0.4` | 720×720, h264 + aac, 4.0 s; `usage.input_images: 1` | $0.32 |
| Chạy lại `meta image ... --output pear.png` với bản sửa | PNG thật, không còn cảnh báo | $0.01 |

Thông số video đo bằng `ffprobe`. File ảnh và video (6.6 MB) chỉ lưu trên máy test, không commit vào repo.

## Đánh giá chất lượng

- **Ảnh:** giống ảnh chụp, ánh sáng tự nhiên, bố cục gọn, chi tiết vỏ táo và mặt gỗ sắc nét.
- **Video từ chữ:** táo lăn tự nhiên, nền xa mờ hợp lý, có tiếng. Ánh sáng ổn định.
- **Video từ ảnh:** giữ đúng bố cục và vật thể của ảnh gốc. Riêng "giọt nước" lại trông giống chất lỏng đỏ hơn là nước, tức là tuân theo prompt chưa chính xác.

## Lỗi và chỗ lệch so với docs

1. **`--output a.png` lưu dữ liệu WebP** (đã sửa trong #690). Meta mặc định trả WebP, còn multix chỉ gửi `output_format` khi có `--format`. `--no-webp` chỉ tắt bước chuyển đổi của multix nên không giúp được. Bản sửa lấy định dạng từ đuôi của `--output`, rồi xác định đuôi file thật theo magic bytes.
2. **Token ảnh bị gắn nhãn audio** (đã sửa trong #690). `measuredUnits` coi mọi output token là `output_audio_tokens`. Bản sửa bỏ các số token này khi bảng giá của model không tính theo token. Số tiền không bị ảnh hưởng.
3. **Model chưa có trên `main`.** Meta mới có trên `dev`/beta, nên bản npm stable (1.33.0) chưa dùng được.
4. **`--dry-run` cần key.** Không có key thì dry-run trả `MISSING_KEY`, nhưng guide khuyên chạy dry-run trước mọi lần chạy trả phí. Chưa mở issue.
5. **`meta image` không có cờ `-o`,** phải dùng `--output`. Đây là ghi chú cách dùng, không phải lỗi.

## Kiểm tra PR #690

- Thêm 3 test trong `tests/unit/providers/meta/image-output-format.test.ts`; toàn bộ 3391 unit test pass.
- Lint và typecheck sạch.
- `npm test` có 1 test fail: `tests/smoke/agent-mode.test.ts` "Codex EXEC dry run redacts URL queries". Test này cũng fail trên `origin/dev` khi chưa có bản sửa, nên là lỗi có sẵn.
- Chưa chạy `npm run verify:docs`.

## Câu hỏi còn mở

- Có mở issue cho việc `--dry-run` đòi key (mục 4) không?
- Có mở issue riêng cho smoke test Codex đang fail trên `dev` không?
- Lỗi `ak secrets grant` báo thiếu `--agent` mà không gợi ý `--agent claude` có nên báo về phía AgentKit không?
