---
title: Workflow
description: Chạy nhiều lệnh multix như một đồ thị trên server multix. Các bước độc lập chạy cùng lúc, biết giá của cả lần chạy trước bước đầu tiên, và lần chạy vượt qua được việc khởi động lại mà không trả tiền hai lần. Có trên CLI, MCP, REST API và dashboard.
---

Workflow là một file tên `multix.workflow.json` nằm trong một
[skill](/vi/guides/mcp-server/#tự-tạo-skill-của-bạn) của bạn. File này liệt kê các
lệnh multix và cho biết bước nào dùng kết quả của bước nào. Server multix chạy nó
cho tài khoản của bạn, bằng các key bạn đã lưu.

File có hai phiên bản:

- **Phiên bản 1** là một danh sách. Các bước chạy lần lượt. Phiên bản này được mô
  tả trong [hướng dẫn MCP](/vi/guides/mcp-server/#workflow-của-skill) và vẫn hoạt
  động như trước.
- **Phiên bản 2** là một đồ thị. Mỗi bước chỉ chờ những bước nó dùng, nên các bước
  khác có thể chạy cùng lúc. Trang này nói về phiên bản 2.

## Viết một đồ thị

Ví dụ này tạo một bức ảnh, một video từ ảnh đó và một bản dựng từ video đó, ở hai
khung hình, cùng một đoạn nhạc không phải chờ bước nào:

```json
{
  "version": 2,
  "description": "A short film in two formats",
  "inputs": { "subject": { "type": "string", "required": true, "max_length": 200 } },
  "matrix": { "ratio": ["16:9", "9:16"] },
  "concurrency": 3,
  "steps": [
    { "id": "still", "command": "gemini generate", "matrix": ["ratio"],
      "options": { "prompt": "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" } },
    { "id": "clip", "command": "openrouter image-to-video", "matrix": ["ratio"],
      "options": { "model": "meta/muse-video-2", "prompt": "waves", "resolution": "720p" },
      "inputs": { "ref-image": "{{steps.still.image[0]}}" } },
    { "id": "edit", "command": "media optimize", "matrix": ["ratio"],
      "options": { "output": "cut.mp4" },
      "inputs": { "input": "{{steps.clip.video[0]}}" } },
    { "id": "music", "command": "elevenlabs music", "options": { "prompt": "calm" } }
  ]
}
```

| Trường | Ý nghĩa |
|---|---|
| `inputs` | Những gì một lần chạy được nhận, giống [phiên bản 1](/vi/guides/mcp-server/#workflow-của-skill). |
| `matrix` | Tối đa 3 danh sách có tên, mỗi danh sách 1 đến 10 giá trị. |
| `concurrency` | Số bước được chạy cùng lúc, 1 đến 4. Mặc định 2. |
| `on_failure` | `stop` (mặc định) hoặc `continue`. Xem [Khi một bước thất bại](#khi-một-bước-thất-bại). |
| `steps` | 1 đến 10 bước theo thứ tự bất kỳ: `id`, một `command` hoặc một [`route`](#để-một-bước-tự-chọn-provider), `args`, `options`, `inputs`, `needs` và `matrix`. |

Giá trị có thể chứa:

- `{{inputs.subject}}`: một input của lần chạy.
- `{{steps.clip.video[0]}}`: video đầu tiên mà `clip` tạo ra. Các loại là `image`,
  `video`, `audio`, `model` và `document`. Loại mà bước đó không bao giờ tạo ra,
  hoặc input không nhận, bị từ chối ngay khi xuất bản.
- `{{steps.clip.outputs[0]}}`: file đầu tiên thuộc loại bất kỳ.
- `{{matrix.ratio}}`: giá trị của bản sao này.

Dùng output của một bước nghĩa là chờ bước đó. Để chờ mà không dùng output, hãy
nêu tên nó trong `needs`: `"needs": ["music"]`. Chuyển file giữa các bước cần
[lưu trữ đầu ra](/vi/guides/mcp-server/#lưu-trữ-đầu-ra).

### Lặp lại bước bằng matrix

Bước có `"matrix": ["ratio"]` chạy một lần cho mỗi giá trị, với tên `still.1` và
`still.2`. Có hai trục thì bước chạy một lần cho mỗi tổ hợp. Các bước dùng chung
một trục được ghép theo từng giá trị: `clip.2` dùng ảnh của `still.2`. Bước không
có trục đó có thể nhận mọi bản sao trong một giá trị dạng danh sách:
`["{{steps.clip.video[0]}}"]`.

Một đồ thị có tối đa 30 bước khi đã tính mọi bản sao. Đồ thị quá lớn, hoặc có các
bước chờ nhau thành vòng tròn, bị từ chối khi xuất bản, trước khi tốn bất kỳ khoản
nào.

## Xem kế hoạch và giá

```bash
multix workflow plan storyboard --input subject="a red bicycle" \
  --max-cost 5 --cost-policy estimate
```

`storyboard` là một skill riêng tư của chính bạn; với skill nhóm, hãy ghi địa chỉ
đầy đủ `skill://team/…`. Các lệnh này cần `MULTIX_API_KEY`, và cần
`MULTIX_REMOTE_URL` nếu bạn dùng server riêng.

Kế hoạch không khởi động và không ghi lại gì. Nó liệt kê từng bước với lệnh,
provider, model, thiết lập, các bước phải chờ và loại file sẽ tạo, rồi cộng giá.
Mỗi mức giá là đã được chứng minh, ước tính hoặc chưa biết; giá chưa biết được ghi
là chưa biết, không bao giờ ghi là 0. Kế hoạch cũng cho biết lần chạy có bắt đầu
được dưới giới hạn chi phí của bạn hay không:

- `strict` (mặc định) chỉ chấp nhận giá đã được chứng minh.
- `estimate` chấp nhận cả giá ước tính, tính theo mức cao nhất.
- Giá chưa biết không bao giờ lọt giới hạn.

## Cho phép, rồi chạy

Tài khoản của bạn phải cho phép một workflow trước khi nó chạy. Quyền này áp dụng
cho đúng một revision và một digest của file. Sau mỗi thay đổi, bạn phải cho phép
lại.

```bash
multix workflow describe storyboard          # các bước, revision và digest
multix workflow authorize storyboard --revision 1 --digest sha256:… \
  --max-cost 5 --cost-policy estimate
multix workflow run storyboard --input subject="a red bicycle"
```

`authorize` cần API key có
[scope `workflows:authorize`](/vi/guides/rest-api/#scope). Agent không thể tự cấp
quyền này qua MCP. Hãy đọc các bước trước.

Trước khi bước đầu tiên chạy, server so giá của cả đồ thị với giới hạn của bạn và
giữ chỗ số tiền đó trong [ngân sách](/vi/guides/usage-and-budgets/#ngân-sách). Hai
lần chạy bắt đầu cùng lúc không thể cùng dùng một khoản tiền còn lại.

`run` mặc định chờ tối đa 30 phút (`--wait-timeout <seconds>`). Với `--no-wait`,
lệnh in ra lần chạy rồi kết thúc; tiếp tục bằng
`multix workflow status <run> --wait`. Lần chạy chỉ tiến lên khi có ai đó đọc nó,
nên hãy đọc đến khi nó là `succeeded`, `failed` hoặc `canceled`.

Số bước thực sự chạy cùng lúc còn tùy giới hạn job mỗi tài khoản của server
([`MULTIX_MAX_JOBS_PER_ACCOUNT`](/vi/guides/mcp-server/#cấu-hình), mặc định 2). Các
bước vượt giới hạn sẽ chờ.

## Khi một bước thất bại

- **`stop`**: không khởi động thêm bước nào. Các bước đang chạy vẫn chạy xong và
  bạn giữ được file của chúng.
- **`continue`**: chỉ bỏ qua những bước cần bước đã thất bại. Các bước khác chạy
  tiếp.

Trong cả hai trường hợp, lần chạy kết thúc là `failed`. `result.partial` là `true`
khi có bước đã thành công; output của chúng vẫn nằm trong lần chạy.
`multix workflow cancel <run>` dừng lần chạy và các job của nó.

### Khoản phí chưa rõ

Kết nối có thể đứt đúng lúc một bước trả phí bắt đầu hoặc kết thúc. multix không
thử lại bước đó như một lần mua mới. Nếu job thật ra đã tồn tại, lần chạy sẽ dùng
tiếp job đó. Nếu phần sử dụng cho thấy job đã chạy nhưng bản ghi của nó không còn,
bước đó thất bại. Nếu không ai biết chắc nó có tốn tiền hay không, bước đó được
nêu trong `unresolved_steps`, và các bước sau nó không khởi động. Hãy mở job của nó
trong [phần sử dụng](/vi/guides/usage-and-budgets/), hoặc kiểm tra ở provider,
trước khi chạy lại workflow.

### Lặp lại một request an toàn

Gửi kèm `idempotency_key` khi bắt đầu. Gửi lại với cùng key và cùng input sẽ trả về
lần chạy đầu tiên (`replayed: true`) thay vì bắt đầu lần thứ hai; cùng key mà input
khác thì bị từ chối. CLI luôn gửi một key và in key đó ra khi không nhận được câu
trả lời. Đọc một lần chạy hai lần, hay khởi động lại server giữa chừng, cũng không
làm một bước chạy hai lần. Server giữ 50 lần chạy: key có lần chạy không còn được
giữ, nhưng vẫn có trong phần sử dụng của bạn, sẽ bị từ chối, nên hãy dùng key mới.

## Chạy lại

Một lần chạy mới không kèm key cũ sẽ tạo lại và trả tiền lại cho mọi thứ, và các
file là file mới. Muốn dùng những gì đã có, hãy yêu cầu rõ:

```bash
multix workflow run storyboard --input subject="a red bicycle" --reuse
```

Một bước chỉ được dùng lại khi trong [thư viện media](/vi/guides/media-library/) có
kết quả trước đó của đúng request ấy. Bước phải nêu `model` và key cần
`library:read`. Bước được dùng lại không tốn tiền và cho biết nó lấy từ lần chạy
nào. Không có `--reuse` thì không có gì được dùng lại.

## Để một bước tự chọn provider

Thay cho `command`, một bước có thể có `route`: một model trên các provider bạn
liệt kê, được chọn theo [chính sách định tuyến](/vi/guides/provider-routing/).

```json
{ "id": "clip",
  "route": { "task": "image-to-video", "model": "seedance-2.5",
             "providers": ["fal", "atlas"], "policy": "priority" },
  "options": { "prompt": "waves", "duration": 5, "resolution": "720p" },
  "inputs": { "image": "{{steps.still.image[0]}}" } }
```

- Route nằm trong file, nên digest bạn đã cho phép bao gồm cả nó. Lần chạy không
  bao giờ dùng provider hay model không có trong đó.
- Các option là `prompt`, `duration`, `resolution`, `aspect-ratio`, `audio` và
  `region`; các input là `image` và `end-image`. Chúng nhận link, không nhận tham
  chiếu thư viện mà bạn truyền làm input của lần chạy.
- `"fallback": true` (kèm `max_attempts`, tối đa 3) thử provider tiếp theo, nhưng
  chỉ sau một lần từ chối chứng minh rằng chưa mua gì. Nó cần giới hạn chi phí
  trong quyền bạn cấp, một server đã
  [bật fallback](/vi/guides/provider-routing/#bật-fallback-trên-server) và có sổ
  ghi sử dụng.

## Giữ lại hồ sơ

```bash
multix workflow record <run>
```

Hồ sơ gồm digest của workflow, provider, model và phiên bản CLI của từng bước, hash
của request và file, id biên nhận, chi phí, và bước nào đã dùng file nào. Hồ sơ
không chứa key hay link có chữ ký. Id trong thư viện chỉ xuất hiện khi thư viện
biết file đó; nếu không thì là `null`. Trong
[thư viện media](/vi/guides/media-library/#file-được-tạo-thế-nào), các file của
một lần chạy cũng được liên kết như vậy.

## Chạy workflow ở đâu

| Nơi | Cách |
|---|---|
| CLI | `multix workflow describe`, `plan`, `authorize`, `revoke`, `run`, `status`, `record`, `cancel`, `list` |
| MCP | [`multix_workflow`](/vi/guides/mcp-server/#workflow-của-skill); tool này không cấp quyền được |
| REST | [`/api/v1/workflows` và `/api/v1/workflow-runs`](/vi/guides/rest-api/#workflow) |
| Dashboard | Mở skill: **Xem giá**, cho phép, chạy và theo dõi các bước |

Trên [server tự vận hành](/vi/guides/self-hosted-server/), lần chạy cần tính năng
chạy job (`MULTIX_LOCAL_JOBS=true` hoặc executor Kubernetes). Mỗi tài khoản có tối
đa 5 lần chạy đang hoạt động và 50 lần chạy được lưu. Lần chạy không tiến lên
trong 24 giờ sẽ hết hạn: lần đọc, liệt kê hoặc khởi động tiếp theo kết thúc nó với
trạng thái `failed`, và không bước nào được khởi động thêm.
