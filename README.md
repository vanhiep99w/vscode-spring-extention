# Spring Config Repo Navigation for VS Code

Extension VS Code để **nhảy từ Java annotation tới file cấu hình Spring** và **từ method Feign tới controller** trong cùng workspace microservices. Đây là bản chuyển từ [zed-spring-tools](https://github.com/vanhiep99w/zed-spring-tools/commit/22dafcbe77d2316d423b40dc24d1546046f1f16f), dùng được song song với Spring Boot Tools và JetBrains Java.

Extension chỉ đọc source và config local. Không cần chạy service, Docker hoặc Config Server; extension không gửi HTTP request và không thay đổi cấu hình runtime.

## Cài đặt

Cần VS Code 1.85 trở lên. Để tự đóng gói thì cần Node.js 22 trở lên và npm.

```sh
git clone https://github.com/vanhiep99w/vscode-spring-extention.git
cd vscode-spring-extention
npm ci
npm test
npm run package
code --install-extension spring-config-navigation-0.2.3.vsix
```

Bạn cũng có thể mở **Extensions** → **…** → **Install from VSIX…** và chọn file `.vsix`. Sau khi cài, chạy **Developer: Reload Window** trong workspace đang dùng.

## Dùng trong project của bạn

1. Mở **thư mục chung** chứa các service và `config-repo/`, không chỉ mở một service. Mỗi service cần khai báo `spring.application.name` trong `src/main/resources/application.properties`, `.yml` hoặc `.yaml`.
2. Đặt con trỏ lên **tên key** trong `@Value("${workspace.region:local}")`, rồi **Ctrl+click** hoặc **F12**. Trên macOS dùng **Cmd+click**. Extension dùng profile khai báo trong file đã lưu của service để tìm key; `local` là fallback chứ không phải key.
3. Với Feign, **Ctrl+click trên tên method**, không phải trên path. Nếu xác nhận được một controller, extension nhảy thẳng. Nếu có nhiều đích hoặc còn điều kiện chưa xác nhận, nó hiện danh sách để bạn chọn. **Go to Implementation** (`Ctrl+F12` trên Linux/Windows) cũng dùng được cho đích đã xác nhận. **F12** trên tên method vẫn là điều hướng Java thông thường.

Bạn cũng có thể mở Command Palette (`Ctrl+Shift+P`) hoặc **Code Actions** (`Ctrl+.`) và chọn:

- **Spring Boot: Find config declaration** — chọn file/dòng khai báo; dùng được cho placeholder trong annotation tự tạo.
- **Spring Boot: Go to API implementation** — xem HTTP verb, path, service và file config đã dùng để đối chiếu controller.

### Cấu hình workspace

Mặc định extension tìm `config-repo/` dưới workspace và thư mục con theo `{application}`. Nếu cấu trúc khác, thêm vào `.vscode/settings.json`:

```jsonc
{
  "springConfigNavigation.configRepo": "config-repo",
  "springConfigNavigation.configSearchPaths": ["{application}", "{profile}/{application}"],
  "springConfigNavigation.apiGatewayRoutes": [
    {
      "origin": "https://gateway.example.test",
      "externalPrefix": "/edge/payments",
      "service": "payments-service",
      "internalPrefix": "/app"
    }
  ]
}
```

`configRepo` là đường dẫn tương đối trong workspace; thư mục gốc của config repo luôn được xét. Chỉ thêm `apiGatewayRoutes` nếu dự án có rule rewrite tương ứng. Nếu `@FeignClient` không có `url`, extension tra URL literal ở `spring.cloud.openfeign.client.config.<contextId>.url`, dùng `name` khi không có `contextId`. URL trong annotation có ưu tiên cao hơn.

## Ví dụ nhanh

Với `spring.profiles.active=dev` đã lưu trong service, khai báo sau trong `config-repo/application-dev.yml`:

```yaml
workspace:
  region: local-dev
```

Trong một lớp Java của service, dùng `@Value("${workspace.region:local}")` từ `org.springframework.beans.factory.annotation.Value`. Ctrl+click trên `workspace.region` sẽ mở dòng `region: local-dev`.

Nếu bạn đã có workspace demo `spring-test`, đây là những điểm có thể thử thêm. Repo extension không chứa các app demo.

| File | Ctrl+click vào | Kết quả |
| --- | --- | --- |
| `OrdersApplication.java` | `workspace.region` | `config-repo/application-dev.yml` |
| `PaymentsApplication.java` | `workspace.region` | `config-repo/application-uat.properties` |
| `OrderNavigationSettings.java` | `demo.orders` hoặc `audit` | Các key con của `demo.orders` hoặc `demo.features.audit` |
| `ShortcutNavigationFeignDemo.java` | `readOne` / `writeOne` | `readStatus` (GET) / `writeStatus` (POST) trong controller |
| Cùng file Feign | `chooseVersion` / `needsConfirmation` | Chọn controller V1/V2, hoặc xác nhận đích khi URL chưa được xác minh |

Các file Feign trong `examples/navigation/` là fixture editor; không cần Maven compile chúng để thử. Tham khảo [wiki](docs/README.md) để xem thiết kế, giới hạn và [cách chạy kiểm thử trong VS Code](docs/agent-guide.md).

## Giới hạn

Đây là tra cứu tĩnh, không xác định giá trị thực tế đang chạy. Config URL phụ thuộc biến môi trường hoặc biểu thức không được dùng để đoán controller. Các mapping có điều kiện `headers`, `params`, `consumes`, `produces` hoặc `version` chưa được đối chiếu sẽ yêu cầu bạn chọn. Workspace lớn có thể cần Spring Boot Tools để cung cấp index route.

[Apache License 2.0](LICENSE) · [Nguồn gốc và kiến trúc](docs/architecture.md)
