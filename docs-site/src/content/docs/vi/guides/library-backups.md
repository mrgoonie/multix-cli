---
title: Sao lưu thư viện
description: Tạo bản sao lưu đã mã hóa cho thư viện media của tài khoản trên multix server, giữ chúng cùng file của bạn ở nơi khác, và khôi phục trên cùng server hoặc server khác, kể cả với bucket khác. File giữ nguyên id, phiên bản và lịch sử.
---

File media nằm trong bucket của riêng bạn. Những gì làm nên một
[thư viện](/vi/guides/media-library/) thì do multix server giữ: tên, thư mục, dự án, phiên
bản, tag, và mỗi file được tạo thế nào. Bản sao lưu là bản sao đã mã hóa của phần đó. Bạn
khôi phục được trên cùng server hoặc server khác, với bucket khác, và mọi file giữ nguyên id.

## Tạo khóa khôi phục

Bản sao lưu được mã hóa bằng khóa khôi phục. Chỉ cần tạo một lần:

```bash
multix library backups key --save-to ./multix-recovery-key.txt
```

**Trong Dashboard**, mở **Thư viện → Sao lưu** và chọn **Tạo khóa khôi phục**.

:::caution[Cất khóa ở nơi khác]
Hãy để khóa trong trình quản lý mật khẩu, không để trên server và không để cạnh bản sao
lưu. Khóa chỉ hiện một lần. Nếu mất cả khóa lẫn server thì không ai đọc được bản sao lưu,
và không có cách nào khác.
:::

Server giữ khóa ở dạng mã hóa, nên tạo được bản sao lưu mà không cần hỏi bạn. Khóa mới
(`--replace`) được dùng từ lúc đó; các bản cũ vẫn cần khóa đã dùng khi tạo chúng.

## Tạo bản sao lưu

```bash
multix library backups create                    # cả thư viện
multix library backups create --project prj_…    # một dự án
multix library backups                           # có những bản nào, bản mới nhất bao lâu rồi
```

Bản sao lưu không bao giờ bị ghi đè: mỗi bản có thư mục riêng trong bucket, dưới `backups/`
trong thư mục của tài khoản. Không có gì tự tạo bản sao lưu. Muốn sao lưu đều đặn, hãy chạy
lệnh này từ cron hoặc CI, với API key có `library:write`. Xóa bản cũ bằng
`multix library backups delete <id>`; lệnh này không bao giờ xóa file media.

| Có trong bản sao lưu | Không có trong bản sao lưu |
|---|---|
| File với id, tên, mọi phiên bản, mã kiểm tra và nơi lưu | **Chính các file media** |
| Thư mục, dự án, bộ sưu tập, tag, alias, điểm và kết quả duyệt | Provider key, thông tin đăng nhập bucket, API key và phiên đăng nhập |
| File được tạo thế nào: prompt, cài đặt, input và chi phí của các lần chạy | [Liên kết công khai](/vi/guides/media-library/#chia-sẻ-file-bằng-liên-kết-công-khai) và mật khẩu của chúng |
| Thùng rác, quy tắc dọn dẹp, cảnh báo chi phí và giá lưu trữ | Job và lượt tải lên đang chạy, cài đặt và job của [mô tả bằng AI](/vi/guides/media-library/#để-ai-mô-tả-file) và phần đã chuẩn bị để [tìm theo ý nghĩa](/vi/guides/media-library/#tìm-theo-ý-nghĩa) (tắt sau khi khôi phục trên server khác), lịch sử sử dụng, ngân sách, hoạt động và skill |

Bản sao lưu của một dự án gồm các file của dự án cùng thư mục, bộ sưu tập, lần chạy và quy
tắc của chúng. [Bộ sưu tập thông minh](/vi/guides/media-library/#bộ-sưu-tập) chỉ có trong
bản sao lưu cả thư viện. File nguồn thuộc dự án khác được nêu tên nhưng không kèm theo.

## Giữ một bản ở nơi khác

Bản sao lưu nằm cùng bucket với file của bạn, nên không giúp được gì khi mất bucket. Hãy
lưu cả hai sang máy khác:

```bash
multix library backups download bkp_… --files --output ./library-backup
```

Chạy lại lệnh để tiếp tục sau khi mất kết nối, hoặc để sửa bản sao: lệnh tải lại các phần
đã mã hóa, và chỉ tải những file media còn thiếu hoặc bị hỏng.

`--files` lưu cả file media, và đối chiếu
từng file với mã kiểm tra. **File media không được mã hóa**: hãy bảo vệ thư mục này như bảo
vệ chính các file. Lệnh thoát với mã `1` khi một file không còn trong bucket, và liệt kê
file đó trong `media.gone`.

## Khôi phục

Trước hết hãy [kết nối bucket](/vi/guides/mcp-server/#lưu-trữ-đầu-ra) trên server cần khôi
phục. Sau đó kiểm tra bản sao lưu, việc này không thay đổi gì, rồi khôi phục:

```bash
multix library backups restore ./library-backup --recovery-key-file ./multix-recovery-key.txt --preview
multix library backups restore ./library-backup --recovery-key-file ./multix-recovery-key.txt --map connected
```

`restore` nhận một thư mục trên máy bạn hoặc id của một bản sao lưu trong bucket. Với thư
mục, lệnh gửi bản sao lưu lên bucket, cùng những file media mà bucket thiếu nếu bạn đã lưu
chúng với `--files`. Khóa của
server khác mở được bản sao lưu của server đó; muốn dùng tiếp khóa ấy ở đây, hãy nhập bằng
`multix library backups key --recovery-key-file <path>`.

### Cho biết file đang ở đâu

Bản sao lưu nhớ bucket của từng file. Khi đó không phải bucket đang kết nối, multix không
tự đoán:

| `--map` | Dùng khi |
|---|---|
| `connected` | File nằm trong bucket đang kết nối với đúng tên cũ, hoặc đang được gửi tới đó: bởi lệnh này, hoặc bởi bản sao bạn làm bằng công cụ như `rclone`. |
| `keep` | File ở lại bucket cũ. Thư viện vẫn liệt kê, nhưng chỉ mở được khi bucket đó được kết nối. |
| `sb_…=connected` | Bản sao lưu có file ở nhiều bucket. Lặp lại cho từng bucket; `--preview` liệt kê chúng. |

Nếu bạn chép nguyên một bucket cùng các thư mục sang bucket khác, các bản sao lưu cũng đi
theo. Hãy khôi phục bản sao lưu đó theo id, và nêu thư mục của nó bằng `--path`.

### Đọc kết quả

```text
bkp_…: restored, everything is there
  The backup was 3 hours old (2026-12-20T08:00:00.000Z); later changes are not in it.
  Records: 412 added, 0 there already, 0 kept as they are here
  Files: 96 verified, 2 with the right size (no checksum to compare), 0 missing, …
  Recovery took 41 s.
```

Tuổi của bản sao lưu chính là phần bạn mất: mọi thay đổi sau đó. Thời gian khôi phục tính
đến khi mọi file đã được tìm trong bucket.

| Trạng thái | Ý nghĩa |
|---|---|
| `checking` | Bản ghi đã trở lại. Server vẫn đang tìm file và tự làm tiếp. |
| `complete` | Mọi file đều có trong bucket. |
| `partial` | Có file `missing` (thiếu), `different` (nội dung khác đang mang tên đó; không bị ghi đè) hoặc nằm ở bucket không kết nối, hoặc có phiên bản không được khôi phục. Lệnh thoát với mã `1`. |

File chưa có vẫn nằm trong thư viện với trạng thái thiếu. Hãy gửi chúng lên, rồi chạy
`multix library backups restores <rst_…> --check`.

### Chạy lại

Khôi phục chỉ thêm vào. Những gì thư viện đã có được giữ nguyên, kể cả khi bản sao lưu ghi
khác, nên bạn có thể khôi phục lại nhiều lần, hoặc khôi phục vào thư viện đang dùng:

- Tên đã có người dùng được thêm số, như `Campaign (2)`. Alias mà file khác đang giữ sẽ bị bỏ.
- Phiên bản mà thư viện đang có với nội dung khác không bị đụng tới, và được liệt kê trong `conflicts`.
- File bạn đã [xóa hẳn](/vi/guides/media-library/#xóa-hẳn-file) trở lại ở trạng thái thiếu, và dùng lại được nếu bạn còn bản để gửi.

### Khi không dùng được bản sao lưu

Mọi phần đều được đọc và kiểm tra trước khi có gì thay đổi. Trong các trường hợp sau, không
có gì được khôi phục:

| `error.remote_code` | Cần làm gì |
|---|---|
| `backup_incomplete` | Thiếu một phần, chẳng hạn sau khi sao chép dở dang. Hãy chép lại, hoặc dùng bản khác. |
| `backup_corrupt` | Một phần đã bị sửa hoặc hỏng, hoặc chứa giá trị không thể có trong thư viện. Hãy tải lại bản sao, hoặc dùng bản sao lưu khác. |
| `backup_unsupported` | Bản này từ server mới hơn: hãy cập nhật server này. Hoặc từ định dạng cũ mà server không còn đọc: hãy khôi phục bằng phiên bản multix đó rồi tạo bản sao lưu mới. |
| `wrong_recovery_key` | Bản này được tạo bằng khóa khác. |
| `recovery_key_needed` | Hãy đưa khóa bằng `--recovery-key-file`. |
| `storage_map_needed` | Hãy thêm `--map`. |

## Tập khôi phục

Bản sao lưu chỉ có giá trị khi bạn đã thử khôi phục nó. Hãy chạy một
[server tự host](/vi/guides/self-hosted-server/) thứ hai, kết nối một bucket trống, rồi khôi
phục vào đó. Thư viện thật của bạn không bị ảnh hưởng.

Không có lệnh hoàn tác việc khôi phục. Nếu lỡ khôi phục vào một tài khoản mới, hãy làm lại
với tài khoản khác. Trước khi khôi phục vào thư viện đang dùng, hãy sao lưu nó và kiểm tra
bằng `--preview`.

## Giới hạn

- Một bản sao lưu có tối đa 400 phần, khoảng 160 MB bản ghi. Thư viện lớn hơn bị từ chối với
  `limit_reached`: hãy sao lưu từng dự án.
- Khôi phục trên server khác giữ nguyên tên lưu trữ của file. multix dùng được file ở đó,
  nhưng không [xóa hẳn](/vi/guides/media-library/#xóa-hẳn-file) được, vì chúng nằm ngoài
  thư mục của tài khoản mới.
- Bản sao lưu vẫn nêu tên các file bạn xóa hẳn về sau, cùng prompt của chúng. Hãy xóa cả bản
  sao lưu khi không được để lại gì.
- Trợ lý AI liệt kê và tạo được bản sao lưu qua MCP. Nó không thấy được khóa khôi phục, không
  khôi phục và không xóa được.
- Để lưu cả một server tự host cùng tài khoản, key và dữ liệu sử dụng, hãy sao chép
  [thư mục dữ liệu của nó](/vi/guides/self-hosted-server/#sao-lưu-và-khôi-phục).

## Đọc bản sao lưu mà không cần multix

Định dạng là `multix.library-backup/v1`: mỗi phần là JSON, được mã hóa bằng AES-256-GCM với
khóa suy ra từ khóa khôi phục bằng HKDF-SHA-256. Có khóa, script này in ra mọi thứ trong một
bản sao lưu đã tải về:

```js title="read-backup.mjs"
// node read-backup.mjs <folder> <file with the recovery key>
import { createDecipheriv, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, keyFile] = process.argv.slice(2);
const read = (name) => readFileSync(join(folder, name));
const { format, id, salt, manifest } = JSON.parse(read("backup.json"));
const secret = Buffer.from(readFileSync(keyFile, "utf8").trim().split("_")[1], "hex");
const key = hkdfSync("sha256", secret, Buffer.from(salt, "base64"), `${format} backup`, 32);

function open(name, bytes) {
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from([format, id, name].join("\n")));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(decipher.update(bytes.subarray(12, -16), null, "utf8") + decipher.final("utf8"));
}

const { parts } = open("backup.json", Buffer.from(manifest, "base64"));
for (const { name } of parts) console.log(JSON.stringify(open(name, read(name))));
```

## Quyền truy cập

`library:read` liệt kê và tải bản sao lưu. `library:write` tạo khóa, và tạo, khôi phục, xóa
bản sao lưu. [REST API](/vi/guides/rest-api/#endpoint) có cùng các thao tác dưới
`/library/backups` và `/library/restores`.
