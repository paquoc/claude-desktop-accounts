# Claude Desktop Accounts

Bảng quản lý nhiều tài khoản Claude Desktop trên Windows, mỗi tài khoản một cửa sổ riêng, mở cùng lúc được.

- **Profile:** mỗi tài khoản là một profile Claude Desktop riêng. Tạo profile mới bằng một nút: app tạo thư mục
  `%APPDATA%\Claude-<tên>` và shortcut `Claude <tên>` ở Start Menu.
- **Mở / chuyển / tắt:** bấm **Mở** để chạy profile, hoặc đưa cửa sổ của nó lên trước nếu đang chạy. Thẻ của profile
  đang mở sáng viền xanh. **Tắt** tắt hẳn profile (như Quit ở khay hệ thống); các phiên Claude Code đang chạy trong
  cửa sổ đó dừng theo, nên phải bấm hai lần.
- **Quota:** % đã dùng của phiên 5 giờ và tuần cho từng tài khoản. Mặc định là số Claude Desktop tự ghi lần gần
  nhất, kèm thời điểm ghi. **Thêm token** cho tài khoản thì có số trực tiếp kèm giờ reset.
- **Tên tài khoản:** hiện theo email khi app tìm thấy trên máy, không thì theo mã tài khoản (accountUuid). Đặt tên
  riêng được.
- **Chuyển session ở tab Code** từ tài khoản này sang tài khoản khác: mỗi profile một cột, session gom theo thư mục
  như sidebar của app; kéo thả sang cột khác. File cũ được backup trước, và có nút Hoàn tác.

App đọc file của Claude Desktop trên máy. Không sửa Claude Desktop, không đọc token đăng nhập của nó. App chỉ gọi
API khi bạn tự thêm token cho một tài khoản (xem [Quota trực tiếp](#quota-trực-tiếp-bằng-token)).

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

1. Bấm **Thêm profile**. Nếu tài khoản đã từng đăng nhập trên máy (kể cả đăng nhập rồi đổi sang acc khác), chọn nó
   ở ô **Dành cho tài khoản**: tên profile tự điền theo email, và thẻ profile báo nếu sau đó bạn đăng nhập nhầm acc.
   Không thì chọn "Tài khoản khác" và tự đặt tên, ví dụ `Work`.
2. **Tắt hẳn mọi cửa sổ Claude khác** (khay hệ thống › Quit). Link đăng nhập `claude://` có thể mở nhầm vào
   cửa sổ đang chạy.
3. Bấm **Mở để đăng nhập** trên profile mới rồi đăng nhập.
4. Nếu profile cũ còn session tab Code của tài khoản này, chúng nằm ở cột "đăng nhập cũ": kéo sang cột profile mới.
5. Từ đó mở profile bằng nút **Mở**, bằng shortcut `Claude Work` ở Start Menu (pin vào taskbar được), hoặc bấm
   **Tạo shortcut ngoài Desktop** trên thẻ profile để có shortcut ngoài Desktop. Shortcut mang icon Claude, lấy từ logo
   trong gói Claude Desktop và lưu ở `claude.ico` trong thư mục app.

Không mở cùng một profile bằng cách khác, ví dụ tự gõ lệnh với một đường dẫn viết khác đi.

## Quota và tên tài khoản

- **Quota** đọc từ `<profile>\plan-usage-history.json`, nơi Claude Desktop ghi % usage mỗi lần nó hiện usage.
  File này không có giờ reset, nên app ghi kèm thời điểm của số liệu. Số phiên 5 giờ cũ hơn 5 giờ thì đã reset
  từ đó. Muốn số mới thì mở profile và xem usage trong app.
- **Tên tài khoản:** `config.json` của Claude Desktop chỉ có mã tài khoản. App tìm email ở hai chỗ:
  - cache của trang claude.ai trong profile (`<profile>\IndexedDB\https_claude.ai_0.indexeddb.leveldb`), chỉ có
    tài khoản đang đăng nhập;
  - `oauthAccount` trong `~/.claude.json` và `~/.claude/backups`, tài khoản Claude Code CLI đăng nhập.

  Email thấy được lưu lại, nên đổi tài khoản rồi vẫn nhớ. Tài khoản đăng nhập từ trước khi có tính năng này có thể
  chưa có email: đăng nhập lại nó một lần (ví dụ ở một profile mới) là app ghi nhận. Không có email thì tên lấy theo
  profile đang đăng nhập tài khoản đó. Muốn đặt tên khác thì bấm nút bút chì trên thẻ, hoặc **Đặt tên tài khoản** ở
  thanh trên cùng. Tên và email lưu ở `.claude\claude-desktop-accounts\state.json`.

## Quota trực tiếp bằng token

`plan-usage-history.json` không có giờ reset và chỉ mới khi bạn mở profile. Muốn số trực tiếp:

1. Đăng nhập tài khoản đó trong Claude Code (`claude`, rồi `/login`), chạy `claude setup-token` và copy token
   (dạng `sk-ant-oat01-…`).
2. Trên thẻ profile, bấm **Thêm token** (dưới thanh quota), dán token, bấm Lưu. Token được kiểm
   tra với Anthropic trước khi lưu.
3. Nếu đã dùng [Claude Usage](../claude-usage) thì không cần tạo token mới: chọn account ở ô **Dùng token đã lưu
   trong Claude Usage** (đọc từ `~/.claude/accounts/<tên>.json`).

Từ đó thẻ hiện nhãn **Trực tiếp**, % phiên 5 giờ và tuần kèm giờ reset. Số liệu lấy từ header rate-limit của một
request Haiku 1 token, tối đa mỗi phút một lần cho mỗi tài khoản (bấm cập nhật để lấy ngay), gần như không tốn quota.
Bấm **Token** trên thẻ để thay hoặc xoá token.

- Token lưu ở `.claude\claude-desktop-accounts\tokens.json`, chỉ server đọc; trang chỉ nhận %, giờ reset và lỗi.
  **Token là mật khẩu**: ai có nó là dùng được quota của tài khoản đó.
- App so org của token với org mà tab Code của profile dùng. Khác org thì thẻ cảnh báo: có thể token được tạo bằng
  tài khoản khác.
- Token hết hạn hoặc bị thu hồi thì thẻ báo lỗi và quay về số Claude Desktop ghi. Tạo token mới rồi bấm **Thay token**.
- Máy phải gọi thẳng được `api.anthropic.com`.

## Chuyển session ở tab Code

- **Chat thường** lưu trên server theo tài khoản, không chuyển được.
- **Session tab Code:** sidebar lấy danh sách từ
  `<profile>\claude-code-sessions\<accountUuid>\<orgUuid>\local_*.json`. Nội dung hội thoại nằm ở
  `~/.claude/projects`, mọi profile dùng chung. Chuyển session là chuyển file json sang thư mục của tài khoản đích.
- **Cách chuyển:** mỗi cột là tài khoản đang đăng nhập của một profile, tức đúng những gì sidebar tab Code của nó
  hiện. Trong cột, session gom theo thư mục như app ("Không có thư mục" là session tạo trong scratch workspace);
  bấm tên thư mục để thu gọn. Click để chọn, Ctrl+click chọn thêm, Shift+click chọn một dãy, rồi kéo sang cột khác.
  Kéo tên thư mục thì chuyển cả thư mục. Rê chuột lên session để xem đường dẫn, lần hoạt động cuối và số lượt.
- **Cả profile nguồn và đích phải đang tắt.** App đang chạy giữ danh sách trong bộ nhớ và có thể ghi đè. Cột của
  profile đang mở bị khoá và có nút Tắt.
- Profile mới đăng nhập mà chưa dùng tab Code thì chưa thả vào được: mở tab Code của nó một lần.
- Session luôn vào org mà app của profile đích đang dùng, vì sidebar chỉ hiện org đó. Nếu chưa biết org đang dùng
  thì session giữ org của nó (khi tài khoản đích có org đó), không thì vào org của session mới nhất trong cột.
- Session nằm ở org khác của cùng tài khoản thì sidebar không hiện. Bảng gắn nhãn "không hiện trong app" và có nút
  **Đưa về org đang dùng** ở đầu cột (thả session vào chính cột của nó cũng được).
- **Session của lần đăng nhập cũ:** đổi tài khoản ngay trong một profile thì session của tài khoản trước vẫn nằm
  trong profile đó nhưng sidebar không hiện. Chúng nằm ở cột viền nét đứt ghi "đăng nhập cũ"; kéo sang cột khác để
  dùng lại. Cột này chỉ kéo ra được, không thả vào được.
- Chuyển xong có nút **Hoàn tác** trong vài giây. Mỗi lần chuyển, file gốc còn được chép vào
  `.claude\claude-desktop-accounts\backups\<thời điểm>\` và ghi vào `moves.log`.

Đây là cách không chính thức, dựa trên cách Claude Desktop 5.x lưu file. Bản cập nhật sau có thể đổi.

## Lưu ý

- Cấu hình MCP (`claude_desktop_config.json`), Cowork và scheduled tasks là riêng từng profile. Muốn dùng ở profile
  mới thì chép tay.
- `~/.claude` (skills, CLAUDE.md, cấu hình Claude Code) là chung cho mọi profile.
- Điều khoản: được có nhiều tài khoản và dùng mỗi tài khoản cho một việc. Không xoay vòng tài khoản để lách quota,
  không cho người khác dùng tài khoản của bạn.

## Gỡ cài đặt

1. Tắt server.
2. Xoá thư mục `%USERPROFILE%\.claude\claude-desktop-accounts` (gồm cả `tokens.json`) và file `Claude Desktop Accounts.bat` trên Desktop.

Profile và shortcut `Claude <tên>` vẫn còn và dùng được. Muốn bỏ một profile thì bấm nút thùng rác trên thẻ của nó
trước khi gỡ: shortcut bị xoá, thư mục vào Thùng rác.
