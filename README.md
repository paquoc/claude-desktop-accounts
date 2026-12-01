# Claude Desktop Accounts

Bảng quản lý nhiều tài khoản Claude Desktop trên Windows, mỗi tài khoản một cửa sổ riêng, mở cùng lúc được.

- **Profile:** mỗi tài khoản là một profile Claude Desktop riêng. Tạo profile mới bằng một nút: app tạo thư mục
  `%APPDATA%\Claude-<tên>` và shortcut `Claude <tên>` ở Start Menu.
- **Mở / chuyển / tắt:** bấm **Mở** để chạy profile, hoặc đưa cửa sổ của nó lên trước nếu đang chạy. Thẻ của profile
  đang mở sáng viền xanh. **Tắt** tắt hẳn profile (như Quit ở khay hệ thống); các phiên Claude Code đang chạy trong
  cửa sổ đó dừng theo, nên phải bấm hai lần.
- **Quota:** % đã dùng của phiên 5 giờ và tuần cho từng tài khoản. Đây là số Claude Desktop tự ghi lần gần nhất,
  kèm thời điểm ghi.
- **Tên tài khoản:** Claude Desktop chỉ lưu mã tài khoản (accountUuid). Đặt tên cho từng tài khoản để dễ nhận.
- **Chuyển session ở tab Code** từ tài khoản này sang tài khoản khác: chọn các dòng, chọn nơi đến, bấm Chuyển.
  File cũ được backup trước.

App chỉ đọc file của Claude Desktop trên máy và không gọi API nào. Không sửa Claude Desktop, không đọc token
đăng nhập của nó.

## Cần có

- Windows 10/11.
- **Claude Desktop bản Microsoft Store, từ 3.1623 trở lên.** Các bản 2.42304.x bỏ qua `--user-data-dir`
  (anthropics/claude-code#103068).
- **Node.js 18 trở lên**: https://nodejs.org

## Cài đặt

Nhấp đúp `install-windows.cmd`. Lệnh này:

- chép app vào `%USERPROFILE%\.claude\claude-desktop-accounts\`;
- tạo `Claude Desktop Accounts.bat` trên Desktop;
- mở bảng ở `http://localhost:8766`. Server chỉ nghe trên máy bạn.

Muốn tắt hẳn server: mở mục **Cách dùng** › **Tắt server**.

## Thêm tài khoản

1. Bấm **Thêm profile**, đặt tên theo tài khoản, ví dụ `Work`.
2. **Tắt hẳn mọi cửa sổ Claude khác** (khay hệ thống › Quit). Link đăng nhập `claude://` có thể mở nhầm vào
   cửa sổ đang chạy.
3. Bấm **Mở để đăng nhập** trên profile mới rồi đăng nhập.
4. Từ đó mở profile bằng nút **Mở**, hoặc bằng shortcut `Claude Work` ở Start Menu (pin vào taskbar được).

Không mở cùng một profile bằng cách khác, ví dụ tự gõ lệnh với một đường dẫn viết khác đi.

## Quota và tên tài khoản

- **Quota** đọc từ `<profile>\plan-usage-history.json`, nơi Claude Desktop ghi % usage mỗi lần nó hiện usage.
  File này không có giờ reset, nên app ghi kèm thời điểm của số liệu. Số phiên 5 giờ cũ hơn 5 giờ thì đã reset
  từ đó. Muốn số mới thì mở profile và xem usage trong app.
- **Tên tài khoản:** mặc định lấy theo tên profile đang đăng nhập tài khoản đó. Muốn đổi thì bấm nút bút chì trên
  thẻ, hoặc **Đặt tên tài khoản** ở thanh trên cùng. Tên lưu ở `.claude\claude-desktop-accounts\state.json`.

## Chuyển session ở tab Code

- **Chat thường** lưu trên server theo tài khoản, không chuyển được.
- **Session tab Code:** sidebar lấy danh sách từ
  `<profile>\claude-code-sessions\<accountUuid>\<orgUuid>\local_*.json`. Nội dung hội thoại nằm ở
  `~/.claude/projects`, mọi profile dùng chung. Chuyển session là chuyển file json sang thư mục của tài khoản đích.
- **Cả profile nguồn và đích phải đang tắt.** App đang chạy giữ danh sách trong bộ nhớ và có thể ghi đè.
- Nơi đến là tài khoản đang đăng nhập của mỗi profile. Profile mới đăng nhập mà chưa dùng tab Code thì chưa chuyển
  vào được: mở tab Code của nó một lần.
- **Session của lần đăng nhập cũ:** đổi tài khoản ngay trong một profile thì session của tài khoản trước vẫn nằm
  trong profile đó nhưng sidebar không hiện. Bảng ghi chúng là "đăng nhập cũ". Nếu có profile khác đang đăng nhập
  tài khoản đó, app hiện gợi ý **Chọn để chuyển sang …**.
- Mỗi lần chuyển, file gốc được chép vào `.claude\claude-desktop-accounts\backups\<thời điểm>\` và ghi vào `moves.log`.
  Muốn hoàn tác thì chép file backup về chỗ cũ, rồi xoá bản ở nơi đến.

Đây là cách không chính thức, dựa trên cách Claude Desktop 5.x lưu file. Bản cập nhật sau có thể đổi.

## Lưu ý

- Cấu hình MCP (`claude_desktop_config.json`), Cowork và scheduled tasks là riêng từng profile. Muốn dùng ở profile
  mới thì chép tay.
- `~/.claude` (skills, CLAUDE.md, cấu hình Claude Code) là chung cho mọi profile.
- Điều khoản: được có nhiều tài khoản và dùng mỗi tài khoản cho một việc. Không xoay vòng tài khoản để lách quota,
  không cho người khác dùng tài khoản của bạn.

## Gỡ cài đặt

1. Tắt server.
2. Xoá thư mục `%USERPROFILE%\.claude\claude-desktop-accounts` và file `Claude Desktop Accounts.bat` trên Desktop.

Profile và shortcut `Claude <tên>` vẫn còn và dùng được. Muốn bỏ một profile thì bấm nút thùng rác trên thẻ của nó
trước khi gỡ: shortcut bị xoá, thư mục vào Thùng rác.
