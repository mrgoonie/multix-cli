/** Vietnamese strings of the backups page; same entries as i18n-backups-en.ts. */

import type { BackupMessages } from "./i18n-backups-en.js";

function age(seconds: number): string {
  if (seconds < 5400) return `${Math.max(1, Math.round(seconds / 60))} phút`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} giờ`;
  return `${Math.round(seconds / 86_400)} ngày`;
}

export const BACKUPS_VI: BackupMessages = {
  title: "Sao lưu thư viện",
  link: "Sao lưu",
  lede: "Một bản mã hóa của mọi thông tin trong thư viện: dự án, thư mục, phiên bản, thẻ, bí danh và cách các file được tạo ra.",
  back: "Về thư viện",
  age,
  newest: (old) => `Bản sao lưu mới nhất đã ${old} tuổi. Các thay đổi sau đó chưa có trong đó.`,
  none: "Chưa có bản sao lưu nào.",
  noKey: "Bản sao lưu được mã hóa bằng khóa khôi phục. Hãy tạo khóa một lần, trước bản đầu tiên.",
  createKey: "Tạo khóa khôi phục",
  newKey: "Khóa khôi phục của bạn",
  newKeyHelp:
    "Hãy lưu lại ngay, ở nơi khác máy chủ này, ví dụ trong trình quản lý mật khẩu. Khóa chỉ hiện một lần này, và nếu mất khóa thì không ai đọc được bản sao lưu.",
  haveKey: "Tôi có khóa từ máy chủ khác",
  otherKey: "Dùng khóa khác",
  otherKeyHelp:
    "Các bản sao lưu mới sẽ dùng khóa mới. Các bản cũ vẫn cần khóa đã dùng khi tạo, nên hãy giữ lại khóa đó.",
  replaceNew: "Thay bằng khóa mới",
  key: "Khóa khôi phục",
  useKey: "Dùng khóa này",
  scope: "Sao lưu những gì",
  everything: "Toàn bộ thư viện",
  create: "Sao lưu ngay",
  filesHelp:
    "File media không nằm trong bản sao lưu mà vẫn ở trong bucket của bạn, nên hãy giữ thêm một bản của chúng:",
  saveBoth: "Lưu bản sao lưu và các file về máy tính",
  list: "Bản sao lưu trong bucket",
  made: "Tạo lúc",
  size: "Dung lượng",
  state: "Trạng thái",
  actions: "Thao tác",
  complete: "Đầy đủ",
  incomplete: "Dở dang",
  restoreThis: "Khôi phục",
  remove: "Xóa",
  more: "Còn nhiều bản sao lưu hơn số trang này hiện được.",
  restore: "Khôi phục một bản sao lưu",
  restoreHelp:
    "Chỉ thêm những gì thư viện chưa có và không đổi những gì đang có. Bạn có thể làm lại mà không lo hỏng gì.",
  backup: "Bản sao lưu",
  savedKey: "Để trống: dùng khóa đã lưu ở đây",
  where: "File media của bản này",
  places: {
    "": "ở cùng bucket như hiện nay",
    connected: "đã hoặc sẽ được chép sang bucket đang kết nối",
    keep: "vẫn ở bucket cũ, cứ để ở đó",
  },
  elsewhere: "Bản sao lưu được chép từ máy chủ khác sang",
  id: "Tên bản sao lưu (bkp_…)",
  path: "Thư mục chứa nó trong bucket này",
  fromComputer: "Nếu bản sao lưu ở trong một thư mục trên máy tính, hãy dùng lệnh này:",
  check: "Chỉ kiểm tra",
  start: "Khôi phục",
  checked: "Có thể khôi phục bản sao lưu này",
  checkedLine: (files, size, old) =>
    `${files} file (${size}), đã ${old} tuổi. Mọi phần đều đọc được.`,
  checkedPlaces: {
    same: "ở trong bucket đang kết nối",
    connected: "sẽ được tìm trong bucket đang kết nối",
    keep: "để nguyên chỗ cũ",
    unknown: "hãy chọn nơi chứa file hiện nay trước khi khôi phục",
  },
  restores: "Các lần khôi phục gần đây",
  noRestores: "Chưa khôi phục lần nào ở đây.",
  states: { checking: "Đang tìm file", complete: "Đầy đủ", partial: "Chưa đủ" },
  fromBackup: (old) => `Từ bản sao lưu đã ${old} tuổi`,
  took: (time) => `mất ${time}`,
  records: (added, there) => `đã thêm ${added} mục, ${there} mục có sẵn`,
  files: {
    waiting: "đang chờ tìm",
    ok: "đã kiểm tra đúng",
    size_only: "đúng dung lượng",
    missing: "bị thiếu",
    different: "khác nội dung",
    disconnected: "ở bucket chưa kết nối",
  },
  renamed: (n) => `${n} tên phải đổi vì trùng tên đang có`,
  aliases: (n) => `${n} bí danh bị bỏ vì file khác đang dùng`,
  conflicts: (n) => `${n} phiên bản không khôi phục được vì thư viện có file khác ở đó`,
  sendMissing: "Để gửi các file còn thiếu từ máy tính, hãy khôi phục lại từ đó:",
  again: "Tìm lại",
};
