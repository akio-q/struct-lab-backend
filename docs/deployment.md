# Dev deployment: environment pinning and safeguards

**Поточний доказовий стан:** [Phase 6 runbook](manual-deployment.md#phase-6-deployment-and-rollback)
фіксує два успішні контрольовані оновлення вручну розгорнутого AWS `dev`:
код `structlab-dev-create-student` і throttling `POST /students`. CDK залишається
reference і не керує цими ресурсами. Перевірки публічного API пройшли **13/13**;
фінальний production release не схвалено.

**Історія P4:** P4-01, P4-02 і P4-03 завершено; P4-03 змерджено в main через PR #4
(merge commit `8314271`). P4-04 Observability & Cost Control реалізовано й
перевірено локально: три explicit CloudWatch Log Groups із 7-day retention і
чотири standard alarms без automatic notifications.
У межах цих задач жодного AWS API-виклику, `cdk bootstrap`, `cdk diff`,
`cdk deploy` або `cdk destroy` не виконувалося; AWS-ресурсів ще не створено і
реальні Cognito users не створювалися, password history і account recovery не
перевірялися. Quota snapshot у розділі 5 отриманий
вручну поза цим workflow. Акаунт залишається на AWS Free Plan; реальні грошові
витрати не передбачені, платні функції не вмикаються без окремого схвалення, але
AWS credits можуть витрачатися, зокрема на CloudWatch Logs ingestion/storage та
alarms після free allowance.

Цей документ описує зафіксоване dev-середовище, локальні перевірки та безпечні
кроки для майбутнього деплою. Він не є дозволом виконувати деплой: кожен
AWS-крок потребує окремого ручного схвалення.

## 1. Цільове середовище

| Параметр | Значення |
| --- | --- |
| AWS account | `677339799150` |
| AWS region | `eu-north-1` |
| AWS CLI profile | `structlab-dev` |
| AWS plan | AWS Free Plan |
| Environment | `dev` |
| CloudFormation stack name | `StructLabBackendStack-dev` |
| CDK construct ID | `StructLabBackendStack` |
| Джерело істини | `lib/environments.ts` |

`bin/app.ts` передає `DEV_ENVIRONMENT` у `StructLabStack`. Стек сам встановлює
`env`, `stackName` і теги; він не бере account/region з випадкових shell-змінних.

## 2. Механізми захисту

1. **Явний `env` у стеку.** `StructLabStack` завжди встановлює
   `{ account: '677339799150', region: 'eu-north-1' }`. Спроба передати інший
   `env` або інший `stackName` завершується помилкою до синтезу.
2. **Перевірка розв'язаного target.** `assertDeploymentTarget()` у `bin/app.ts`
   перевіряє `CDK_DEFAULT_ACCOUNT` і `CDK_DEFAULT_REGION` (з fallback на
   `AWS_REGION`/`AWS_DEFAULT_REGION`). Якщо CDK CLI розв'язав інший акаунт або
   регіон, синтез зупиняється з поясненням.
3. **Локальний synth без credentials.** Якщо `CDK_DEFAULT_ACCOUNT` не
   розв'язаний, перевірка не блокує `pnpm synth`: explicit `env` у стеку все одно
   фіксує цільовий акаунт і регіон.
4. **Перевірка після `super()`.** Стек додатково перевіряє, що фактичні
   `account`, `region` і `stackName` збігаються з конфігурацією.
5. **CDK CLI check.** Оскільки стек має explicit `env`, CDK CLI відмовляється
   деплоїти його в інший акаунт/регіон, ніж зазначено в стеку.
6. **Теги ресурсів.** До всіх тегованих ресурсів застосовуються:

| Key | Value |
| --- | --- |
| `Project` | `StructLab` |
| `Service` | `struct-lab-backend` |
| `Environment` | `dev` |
| `ManagedBy` | `AWS CDK` |

7. **Секрети.** У репозиторії немає access keys, паролів або тимчасових
   credentials. Для деплою використовуйте AWS CLI profile `structlab-dev` або
   SSO; не додавайте ключі у файли проєкту.
8. **CORS allowlist.** `bin/app.ts` викликає `assertValidCorsOrigins()` до
   синтезу. Список origin зберігається в `DEV_ENVIRONMENT.corsAllowedOrigins`;
   wildcards та неканонічні origins відхиляються. Деталі — в розділі 3.
9. **Throttling.** `bin/app.ts` викликає `assertValidThrottling()` до синтезу.
   Значення зберігаються в `DEV_ENVIRONMENT.throttling`; невалідні rate/burst
   відхиляються. Деталі — в розділі 4.
10. **Concurrency decision.** P4-02.4 не додає reserved або provisioned
    concurrency, Lambda versions/aliases чи quota increase і не змінює
    конфігурацію Lambda. Деталі та quota snapshot — в розділі 5.
11. **Request hardening.** `POST /students` приймає лише
    `Content-Type: application/json` (з опційним `charset=utf-8`) і не більше
    **4096 decoded bytes**. Перевірки виконуються до JSON parsing і запису в
    DynamoDB; некоректний `Content-Type` повертає `415`, перевищення ліміту —
    `413`. Це application-level захист, не edge-level, не WAF і не заміна
    per-IP rate limiting. Деталі — в розділі 2.1.
12. **Cognito lifecycle.** `TeachersUserPool` явно має
    `FeaturePlan.ESSENTIALS`, `deletionProtection: true` і
    `RemovalPolicy.RETAIN`. App Client і група `teachers` зберігають типову
    поведінку видалення. Stack termination protection навмисно не ввімкнено.
    Деталі — в розділі 13.6.
13. **Cognito token security.** Існуючий App Client має 15-хвилинний access
    token, 7-денний refresh token і явно увімкнений token revocation.
    Refresh-token rotation вимкнено, ID token validity не змінювалася.
    Деталі та обмеження — в розділі 13.7.
14. **Cognito account security.** User Pool має password history 5,
    temporary password validity 3 дні і admin-only account recovery. App Client
    приховує user-existence errors. Наявні паролі не скидаються, self-service
    recovery вимкнений. Деталі та обмеження — в розділі 13.8.

### 2.1. Request hardening для `POST /students`

- Обов'язковий `Content-Type: application/json`; допускається параметр
  `charset=utf-8`. Регістр назви заголовка й media type не має значення.
- Максимальний розмір тіла — **4096 decoded bytes**. Для UTF-8 рахуються байти,
  а не довжина JavaScript-рядка; base64-тіло спершу декодується.
- Перевірки виконуються в порядку: `Content-Type` → розмір тіла → JSON parsing →
  валідація полів → запис у DynamoDB.
- Відсутній або некоректний `Content-Type` → `415`; перевищення ліміту → `413`.
- Відхилені запити не створюють записів у DynamoDB.
- Це **application-level** обмеження. API Gateway усе одно приймає більші payload
  до platform limits; це не edge-level захист, не WAF і не anti-spam механізм.

## 3. CORS

CORS налаштований нативно на API Gateway HTTP API (`corsPreflight` у
`lib/struct-lab-stack.ts`). Окремого `OPTIONS`-маршруту та Lambda-заголовків
немає: preflight обробляє API Gateway.

| Параметр | Значення |
| --- | --- |
| Дозволені origins | `http://localhost:3000`, `https://struct-lab-playground.vercel.app` |
| Дозволені методи | `GET`, `POST` |
| Дозволені headers | `content-type`, `authorization` |
| `ExposeHeaders` | `retry-after` |
| `AllowCredentials` | `false` |
| `MaxAge` | `300` секунд |
| Wildcards | заборонені |

Джерело істини — `DEV_ENVIRONMENT.corsAllowedOrigins` у `lib/environments.ts`.
Валідатор відхиляє порожній список, дублікати, wildcards, trailing slashes,
paths, query strings, fragments, credentials, не-HTTP(S) схеми, HTTP поза
`localhost` і неканонічні origins (наприклад, uppercase host або default port).
Повідомлення про помилки не містять значення origin, щоб випадково не
розкрити embedded credentials.

Next.js локально працює на `http://localhost:3000`, тому dev-proxy не потрібен.
Браузер сам виконує preflight для `POST /students` і для `GET /admin/students` із
`Authorization`. Access token передається як `Authorization: Bearer ...`;
cross-origin cookies не використовуються (`AllowCredentials: false`).

Майбутній HTTPS-origin фронтенду додається точним рядком у
`corsAllowedOrigins`; origin `https://struct-lab-playground.vercel.app`
вже є в reference та був підтверджений на живому API в Phase 6. Зміна
reference не змінює вручну налаштований API; зміни потребують нових перевірок
та окремого схвалення. Wildcard використовувати не можна.
`ExposeHeaders: ['retry-after']` дозволяє браузеру прочитати заголовок, якщо
він присутній і відповідь проходить CORS. Заголовок потрібно враховувати
**коли він присутній**. P6-03e.1 не спостерігав `Retry-After`; фактичне
повернення заголовка, його читабельність у браузері та CORS на gateway
`429`/`5xx` залишаються непідтвердженими.

CORS не є автентифікацією, rate limiting, WAF або anti-spam захистом.
`GET /admin/students` усе одно вимагає Cognito access token і групу `teachers`.
Відповіді `401`, `403`, `429` і gateway-generated `500` від Lambda throttling
можуть не містити CORS-заголовків, якщо їх генерує API Gateway, а не інтеграція;
це перевіряється після деплою.

## 4. Throttling

На існуючому `$default` P6-03d.2 зберіг `DefaultRouteSettings` і додав лише
`RouteSettings` для `POST /students` через AWS CLI. У CDK reference ці
налаштування описано через L1 escape hatch (`CfnStage`); Phase 6 не
розгортав стек і не перестворював stage. Rollback потребує окремого схвалення;
процедуру описано в
[runbook](manual-deployment.md#narrow-rollback-procedures--separate-approval-required).

| Параметр | Значення |
| --- | --- |
| Rate limit (stage default) | `10` requests per second |
| Burst limit (stage default) | `20` |
| `POST /students` rate limit | `5` requests per second |
| `POST /students` burst limit | `10` |
| Stage | `$default` |
| `AutoDeploy` | `true` |
| Інші routes | stage default `10`/`20` |
| Перевищення | `429 Too Many Requests` |

Джерело істини — `DEV_ENVIRONMENT.throttling` і
`DEV_ENVIRONMENT.registrationThrottling` у `lib/environments.ts`.
`bin/app.ts` викликає `assertValidThrottling()` для обох до синтезу: rate має
бути positive finite number, burst — positive integer.

Route override застосовується лише до `POST /students`; `GET /health` і
`GET /admin/students` не мають override і використовують stage default.

Це best-effort обмеження на рівні stage/route, а не per-IP або per-user quota.
Усі клієнти поділяють один ліміт, тому один клієнт може вичерпати burst для
інших. Throttling не є гарантованим hard limit, WAF або spending cap, не
гарантує Lambda concurrency і не запобігає всім зловживанням. Lambda reserved
concurrency не налаштований. Повторний `POST /students` після `429` може
створити дублікат, бо idempotency не реалізована.

## 5. Lambda concurrency і quota awareness

### 5.1. Фактичні account quotas

Спостережено вручну через `aws lambda get-account-settings` (profile
`structlab-dev`, region `eu-north-1`, AWS Free Plan):

| Параметр | Значення |
| --- | --- |
| `ConcurrentExecutions` | `10` |
| `UnreservedConcurrentExecutions` | `10` |
| `FunctionCount` | `0` |
| `TotalCodeSize` | `0` |

Це account-specific snapshot на момент P4-02.4, а не постійний ліміт AWS Free
Plan. AWS може змінити квоту; перед деплоєм її треба перевірити знову.

### 5.2. Рішення

- Reserved concurrency не налаштовується.
- Provisioned concurrency не налаштовується.
- Quota increase не запитується.
- Існуюча конфігурація Lambda не змінюється.
- API Gateway stage default залишається `10 req/s`, burst `20`; `POST /students`
  має route override `5 req/s`, burst `10`.
- Акаунт залишається на AWS Free Plan.

Reserved concurrency лише зменшує спільний unreserved pool і не створює
додаткової ізоляції між клієнтами; provisioned concurrency є платною функцією.
Для dev достатньо best-effort API Gateway throttling, тому інфраструктура в
P4-02.4 не змінювалася.

### 5.3. Спільний pool і наслідки

Усі три Lambda-функції (`GET /health`, `POST /students`,
`GET /admin/students`) використовують один регіональний unreserved pool.
Сплеск публічних `POST /students` може вичерпати всі 10 executions; тоді інші
маршрути тимчасово не виконуватимуться.

API Gateway throttling обмежує швидкість запитів на stage, але не гарантує
concurrency isolation, per-IP fairness або hard spending cap. Якщо Lambda
відхиляє invocation через throttling, API Gateway може повернути
gateway-generated `500` замість `429`. Така відповідь може не містити
CORS-заголовків, тому браузер може показати мережеву помилку.

Повторний `POST /students` після `500`, `429` або таймауту може створити
дублікат: idempotency не реалізована. Фронтенд має уникати агресивних retry і
повторювати `POST` лише після підтвердження користувача.

### 5.4. Перевірка перед деплоєм

```bash
aws lambda get-account-settings \
  --profile structlab-dev \
  --region eu-north-1
```

Зафіксуйте `ConcurrentExecutions` і `UnreservedConcurrentExecutions`. Якщо вони
відрізняються від snapshot, оновіть документацію і перегляньте ризик
вичерпання pool. Не запитуйте quota increase без окремого схвалення.

### 5.5. Контрольована post-deploy перевірка

Після окремо схваленого деплою в dev:

- переконатися, що звичайні запити до всіх трьох маршрутів працюють;
- під контрольованим навантаженням перевірити поведінку при вичерпанні
  concurrency (паралельні запити до `/health` і `POST /students`);
- зафіксувати фактичні статуси: `429` від API Gateway throttling і/або `500`
  від Lambda throttling;
- перевірити CORS-заголовки на цих відповідях;
- не спрямовувати тест на production і не перевищувати dev-квоту.

Тут ця перевірка **не виконувалася**.

## 6. Локальні перевірки без AWS

Виконуйте з кореня репозиторію:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm synth
```

Точна безпечна команда для synth:

```bash
pnpm synth
```

Вона не потребує AWS-ключів, не створює ресурсів і не робить AWS API-викликів.
Очікуваний результат:

- `cdk.out/StructLabBackendStack.template.json`;
- `CorsConfiguration` у `AWS::ApiGatewayV2::Api` з origins
  `http://localhost:3000` і `https://struct-lab-playground.vercel.app`,
  методами `GET`/`POST`, headers `content-type`/`authorization`,
  `ExposeHeaders: ['retry-after']`, `AllowCredentials: false`, `MaxAge: 300`;
- `AWS::ApiGatewayV2::Stage` (`$default`, `AutoDeploy: true`, незмінний logical
  ID) з `DefaultRouteSettings`: `ThrottlingRateLimit: 10`,
  `ThrottlingBurstLimit: 20`, і `RouteSettings` з єдиним override
  `POST /students`: `ThrottlingRateLimit: 5`, `ThrottlingBurstLimit: 10`;
- `AWS::DynamoDB::Table` `StudentsTableDAB56938` з
  `DeletionProtectionEnabled: true`, `OnDemandThroughput` 25/25,
  `BillingMode: PAY_PER_REQUEST`, незмінними key schema/encryption і
  `DeletionPolicy`/`UpdateReplacePolicy` `Delete`;
- `AWS::Cognito::UserPool` `TeachersUserPoolA87A0CBA` з
  `UserPoolTier: ESSENTIALS`, `DeletionProtection: ACTIVE` і
  `DeletionPolicy`/`UpdateReplacePolicy` `Retain`;
- User Pool account security: `PasswordHistorySize: 5`,
  `TemporaryPasswordValidityDays: 3`, а `AccountRecoverySetting` містить лише
  `admin_only`; existing password complexity не змінюється;
- `AWS::Cognito::UserPoolClient` `TeachersUserPoolTeachersAppClient7A8BA630` і
  `AWS::Cognito::UserPoolGroup` `TeachersUserPoolTeachersGroupABBE489E` без
  явних `DeletionPolicy`/`UpdateReplacePolicy` (типова поведінка — видалення);
- App Client token settings: `AccessTokenValidity: 15`,
  `RefreshTokenValidity: 10080` (7 днів у хвилинах, оскільки CDK L2 нормалізує
  refresh validity до хвилин), `EnableTokenRevocation: true`,
  `TokenValidityUnits: { AccessToken: minutes, RefreshToken: minutes }`;
  `IdTokenValidity` і `RefreshTokenRotation` відсутні, `ExplicitAuthFlows`
  зберігає `ALLOW_USER_SRP_AUTH` і `ALLOW_REFRESH_TOKEN_AUTH`,
  `GenerateSecret: false`, `PreventUserExistenceErrors: ENABLED`;
- відсутність `ReservedConcurrentExecutions` у всіх `AWS::Lambda::Function`;
- відсутність `AWS::Lambda::Version` і `AWS::Lambda::Alias` (provisioned
  concurrency не налаштована);
- попередження CDK про поєднання `RemovalPolicy.DESTROY` з увімкненим
  deletion protection (очікувано для навчального середовища);
- повідомлення про незадані feature flags (інформаційне).

Перевірити назву стека без деплою:

```bash
pnpm exec cdk ls
```

Очікуваний рядок:

```text
StructLabBackendStack (StructLabBackendStack-dev)
```

Якщо у shell залишилися змінні від іншого AWS-середовища, app навмисно
зупиниться. Для чистого локального synth у PowerShell:

```powershell
Remove-Item Env:CDK_DEFAULT_ACCOUNT -ErrorAction SilentlyContinue
Remove-Item Env:CDK_DEFAULT_REGION -ErrorAction SilentlyContinue
Remove-Item Env:AWS_REGION -ErrorAction SilentlyContinue
Remove-Item Env:AWS_DEFAULT_REGION -ErrorAction SilentlyContinue
pnpm synth
```

Не вимикайте перевірку в коді, щоб обійти це обмеження.

## 7. Майбутні кроки деплою (не виконано в P4-01–P4-04)

Наведені команди призначені для наступних задач Фази 4 після окремого
схвалення. P4-01, P4-02, P4-03 і P4-04 їх **не виконували**. P4-04
Observability & Cost Control реалізовано локально; наступний крок — Code Review,
потім **P4-05 Pre-deployment Verification**. **P4-06 AWS Deployment**
виконується лише після окремого явного схвалення.

1. Встановити/налаштувати AWS CLI v2 і profile `structlab-dev` з регіоном
   `eu-north-1`.
2. Перевірити особу та акаунт:

   ```bash
   aws sts get-caller-identity --profile structlab-dev
   aws configure get region --profile structlab-dev
   ```

   Очікуваний account — `677339799150`, регіон — `eu-north-1`.

3. Повторно перевірити Lambda account quotas (розділ 5.4):

   ```bash
   aws lambda get-account-settings \
     --profile structlab-dev \
     --region eu-north-1
   ```

   Не запитувати quota increase без окремого схвалення. Якщо значення
   відрізняються від snapshot, оновити документацію перед деплоєм.

4. Виконати bootstrap (окреме схвалення):

   ```bash
   pnpm exec cdk bootstrap aws://677339799150/eu-north-1 --profile structlab-dev
   ```

5. Переглянути diff перед деплоєм (окреме схвалення):

   ```bash
   pnpm exec cdk diff --profile structlab-dev
   ```

6. Виконати деплой (окреме схвалення):

   ```bash
   pnpm exec cdk deploy --profile structlab-dev
   ```

7. Перевірити CORS preflight після деплою (окреме схвалення; тут не
   виконувалося):

   ```bash
   curl -i -X OPTIONS "<HttpApiUrl>/students" \
     -H "Origin: http://localhost:3000" \
     -H "Access-Control-Request-Method: POST" \
     -H "Access-Control-Request-Headers: content-type"
   ```

   Очікувано: успішний 2xx із заголовком
   `access-control-allow-origin: http://localhost:3000`,
   `access-control-allow-methods` містить `POST`,
   `access-control-allow-headers` містить `content-type`,
   `access-control-max-age: 300`. Фактичний статус (зазвичай `204`) зафіксувати
   під час post-deploy перевірки. Запит з origin поза allowlist не повинен
   отримувати `access-control-allow-origin`.

8. Перевірити gateway-generated помилки. `401`/`403` для `/admin/students`,
   `429` від API Gateway throttling і `500` від Lambda throttling мають
   повертати CORS-заголовки для дозволеного origin. Якщо їх немає, браузер
   покаже мережеву помилку замість статусу; це потребує окремого рішення в
   наступних підзадачах.

9. Перевірити throttling під контрольованим навантаженням (окреме схвалення;
   тут не виконувалося):

   ```bash
   for i in $(seq 1 50); do
     curl -s -o /dev/null -w "%{http_code}\n" "<HttpApiUrl>/health"
   done | sort | uniq -c
   ```

   Очікувано: частина запитів отримує `429 Too Many Requests` після
   вичерпання burst 20. Результат best-effort: точна кількість `429` залежить
   від таймінгу та account-level limits. Перевірку виконувати лише в dev і не
   спрямовувати на production.

10. Перевірити вичерпання Lambda concurrency (окреме схвалення; тут не
    виконувалося). Використати контрольовану кількість паралельних запитів до
    `/health` і `POST /students`, не перевищуючи dev-квоту, та зафіксувати
    фактичні статуси. Очікувано: або `429` від API Gateway throttling, або
    gateway-generated `500` від Lambda throttling; обидва варіанти є
    best-effort. Перевірити CORS-заголовки і не спрямовувати тест на
    production.

## 8. Відкат і видалення

- Невдале створення/оновлення CloudFormation зазвичай відкочується автоматично.
  Перевіряйте події стека в AWS Console або через CDK CLI.
- `cdk destroy` є операцією знищення даних. Локально синтезована конфігурація
  P4-03.2 має `RemovalPolicy.DESTROY` і увімкнений deletion protection, тому
  CloudFormation не зможе видалити таблицю, доки захист не вимкнено окремо
  схваленим рішенням. `cdk destroy` або rollback може завершитися помилкою.
  Вимкнення deletion protection не видаляє таблицю чи її записи; воно лише
  дозволяє подальше авторизоване видалення таблиці, яке знищить усі записи
  студентів. Вимкнення захисту та видалення таблиці потребують окремого
  схвалення. Перед видаленням потрібен явний export/backup і перевірка його
  повноти. Детальний runbook — у розділі 13.
- Cognito User Pool має `RETAIN` і deletion protection, тому CloudFormation не
  може видалити pool, доки захист не вимкнено окремо схваленим рішенням.
  `cdk destroy` або rollback може завершитися помилкою. Вимкнення deletion
  protection не видаляє pool або users; воно лише дозволяє подальше авторизоване
  видалення, після якого users не зможуть увійти. App Client і група `teachers`
  явного `RETAIN` не мають, тому після успішного видалення stack pool може
  залишитися поза CloudFormation management, а client і група можуть бути
  видалені. Membership і client configuration не можна вважати збереженими;
  повторний deploy не перевикористовує retained pool автоматично. Деталі — в
  розділі 13.6.
- Не запускайте `cdk destroy` на середовищі, де є дані, без окремого
  runbook і схвалення.

## 9. Межі P4-01–P4-04

P4-01 не додає throttling, WAF, budgets, alarms, PITR, deletion protection, MFA
або інші задачі Фази 4. P4-02.1 додає application-level request hardening для
`POST /students` (`Content-Type: application/json`, 4096 decoded bytes,
`413`/`415`); це не edge-level захист. P4-02.2 додає native CORS для
`http://localhost:3000`. P4-02.3 додає best-effort throttling на default stage
(`10 req/s`, burst `20`). P4-02.4 додає лише документацію та regression-тест:
reserved і provisioned concurrency не налаштовані, quota increase не
запитується, Lambda configuration не змінюється. Жодна з цих задач не додає
per-IP rate limiting, WAF, CAPTCHA або CORS для задеплоєного HTTPS-домену.
Поточні API-маршрути, Lambda handlers, DynamoDB schema, Cognito authorization
behavior та IAM не змінювалися.

P4-03.1 є documentation-only: він не змінює application code, CDK, IAM,
DynamoDB, Cognito, tests, dependencies або lockfiles; не створює AWS-ресурсів і
не виконує AWS API/CLI-викликів.

P4-03.2 змінює лише властивості існуючої `StudentsTable` у
`lib/struct-lab-stack.ts`: `deletionProtection: true`,
`maxReadRequestUnits: 25`, `maxWriteRequestUnits: 25`. Application code,
handlers, repository, Cognito, IAM, API contracts і Lambda environment не
змінюються. Це локальна зміна; AWS deploy і throughput testing не виконувалися.

P4-03.3 змінює лише властивості існуючого `TeachersUserPool`:
`featurePlan: FeaturePlan.ESSENTIALS` і `deletionProtection: true`. Construct
ID, logical ID, `RETAIN`, App Client і група `teachers`, naming, password
policy, MFA, auth flows, access token TTL, account recovery, JWT authorizer і
exact `teachers` authorization не змінюються. Це локальна зміна; AWS deploy,
автентифікація, lifecycle і recovery testing не виконувалися.

P4-03.4 змінює лише token-властивості існуючого App Client:
`accessTokenValidity: Duration.minutes(15)`,
`refreshTokenValidity: Duration.days(7)` і `enableTokenRevocation: true`.
Construct ID, logical ID, User Pool, група `teachers`, auth flows, password
policy, MFA, account recovery, JWT authorizer і API contracts не змінюються.
Refresh-token rotation, OAuth/Hosted UI, Cognito domain, identity providers,
Lambda triggers і advanced security не вмикаються. ID token validity явно не
задається, тому Cognito default (60 хвилин) зберігається. Це локальна зміна;
AWS deploy і перевірка реальної token/revocation поведінки не виконувалися.

P4-03.5 змінює лише account-security властивості існуючих Cognito ресурсів:
`passwordHistorySize: 5`, `tempPasswordValidity: Duration.days(3)`,
`accountRecovery: AccountRecovery.NONE` і `preventUserExistenceErrors: true`.
Existing password complexity, construct IDs, logical IDs, User Pool tier,
deletion protection, `RETAIN`, App Client token settings, auth flows, група
`teachers`, JWT authorizer, API contracts, DynamoDB та IAM не змінюються.
Self-service recovery вимикається; administrative recovery API, frontend
recovery UI, messaging infrastructure і automated account-management scripts
не додаються. Це локальна зміна; AWS deploy, реальний login, password reset,
temporary-password expiry і recovery testing не виконувалися.

P4-03.5 завершує інфраструктурні зміни P4-03. P4-03.6 Final Review — фінальний
security audit PASS. Коригувальні зміни LOW-01–LOW-04 та INFO-03 не додають
AWS-ресурсів, не змінюють logical IDs і не послаблюють deployment restrictions.
LOW-04 додає `cache-control: no-store` до Lambda JSON responses, тому Lambda
asset hash може змінитися; це не інфраструктурна зміна.

P4-04 додає лише три explicit CloudWatch Log Groups (7-day retention,
`RemovalPolicy.DESTROY`) і чотири standard-resolution alarms без actions.
Alarm-и: `Errors` для трьох Lambda та `5xx` для HTTP API з dimensions `ApiId` і
`Stage`. SNS, email subscriptions, AWS Budgets, dashboards, custom metrics,
detailed API Gateway metrics, high-resolution metrics, throttling/concurrency
changes, Lambda handler/IAM changes та додаткові logging services не додані.
Alarm-и не надсилають автоматичних notifications; їх треба перевіряти вручну в
CloudWatch. AWS deployment не виконувався.

## 10. Data governance (P4-03.1)

Цей розділ фіксує policy для dev-даних. Він не є технічним контролем і не
змінює поточну конфігурацію стека.

### 10.1. Фактичні поля та класифікація

За `src/students/types.ts` і `src/handlers/create-student.ts` таблиця студентів
містить лише чотири поля:

| Поле | Формат | Класифікація |
| --- | --- | --- |
| `studentId` | UUID v4, генерується сервером | Псевдонімний ідентифікатор; пов'язує записи, але сам по собі не ідентифікує людину |
| `fullName` | Рядок, 1–200 символів після `trim()` | Персональні дані; пряма ідентифікація |
| `group` | Рядок, 1–50 символів після `trim()` | Потенційний непрямий ідентифікатор у поєднанні з ПІБ |
| `createdAt` | ISO 8601 | Метадані; квазі-ідентифікатор у поєднанні з іншими полями |

`studentId` не є публічним ідентифікатором, але він зв'язує записи в межах
таблиці. `group` разом із `fullName` може звузити коло осіб, тому
розглядається як потенційний непрямий ідентифікатор. `createdAt` сам по собі
не ідентифікує людину, але в поєднанні з іншими полями може бути
квазі-ідентифікатором.

### 10.2. Synthetic-only policy

- Dev призначений **лише для синтетичних даних**. Синтетичні імена, групи та
  request payloads **можуть** з'являтися в документації та test fixtures;
  приклади `Іван Петренко` і `ІП-21` — вигадані.
- Реальні імена, контактні дані, адреси, ідентифікатори студентів або інші
  персональні дані вносити заборонено.
- Реальні credentials, passwords, tokens і AWS credentials заборонені в
  документації, fixtures, запитах і експортах.
- Заборонено додавати чутливі дані (стан здоров'я, фінанси, оцінки тощо) без
  окремого privacy/security review.
- Публічний `POST /students` не може технічно enforce synthetic-only policy:
  endpoint приймає будь-який валідний payload. Дотримання policy залежить від
  процесу, review і дисципліни maintainer-ів.
- Dev **не схвалений** для обробки реальних персональних даних студентів.

### 10.3. Логи, Git та інші канали

- Дані студента й тіло запиту не повинні потрапляти в application logs,
  **навіть якщо значення синтетичні**. Для помилок логується лише назва класу
  помилки; logging student data і request bodies заборонено.
- Реальні ПІБ, контактні дані, ідентифікатори студентів та інші персональні
  дані не повинні з'являтися в Git commits, test fixtures, screenshots або
  shared reports. Синтетичні тестові значення в документації та fixtures
  дозволені.
- Credentials, passwords, tokens і AWS credentials не повинні з'являтися в
  student registration payloads, logs, Git, документації, fixtures,
  screenshots, reports або exports.
- Легітимна автентифікація через Cognito, авторизовані AWS CLI sessions і
  Bearer access token у заголовку `Authorization` дозволені; authentication
  behavior не змінюється.
- Перед публікацією screenshots або звітів перевірте, що в них немає реальних
  даних, токенів, cookie, AWS account identifiers або інших секретів.

## 11. Retention policy (P4-03.1)

### 11.1. Правило

- Кожен запис видаляється за першою з двох подій:
  - досягнення **30 днів** з моменту створення, навіть якщо тестування ще
    триває;
  - завершення відповідного тестування, навіть якщо запис молодший за 30 днів.
- Активне тестування не продовжує 30-денний максимум.
- Уповноважений maintainer виконує ручний review **щодня**, поки існують
  тестові дані або експорти.
- Для кожного запису й експорту фіксується точний deletion deadline; окреме
  схвалення на видалення отримується до настання цього deadline.
- Cleanup виконується після кожного завершеного тестового циклу.
- Оригінальний 30-денний ліміт не перевищується за жодних обставин.
- Якщо експорт містить кілька записів, застосовується найраніший відповідний
  deletion deadline.
- Очищення виконує вповноважений maintainer вручну.
- Maintainer вручну перевіряє, що прострочені або завершені тестові записи
  відсутні.
- Зовнішні експорти мають той самий максимальний строк — 30 днів або до
  завершення тестування. Після цього експорт і ключ доступу безпечно
  видаляються.
- Повторний export не скидає 30-денний строк: він рахується від `createdAt`
  оригінального запису, а не від дати нового export.
- Restore не змінює оригінальний `createdAt` і не продовжує retention.
- Export retention не може продовжувати retention оригінальних записів;
  записи, які досягли або перевищили свій retention deadline, не
  відновлюються.

### 11.2. Ручна процедура очищення

1. Під час щоденного review визначити записи, які досягли 30 днів з моменту
   створення, і записи, чиє відповідне тестування завершено.
2. Переконатися, що для кожного запису спрацював хоча б один із двох тригерів:
   30-денний строк або завершення тестування. Активне тестування не є підставою
   залишити запис після 30 днів.
3. Зафіксувати точний deletion deadline для кожного запису й експорту та
   отримати окреме схвалення на AWS-операцію до його настання.
4. Видалити записи через схвалену operator-процедуру. Окремого delete API або
   автоматизованого скрипта в репозиторії немає.
5. Повторно перевірити, що прострочені та завершені тестові записи відсутні.
6. Зафіксувати факт очищення без ПІБ, токенів або інших персональних даних.

### 11.3. Policy versus technical control

Це **операційна policy**, а не автоматично забезпечений контроль. DynamoDB не
видаляє записи автоматично. У P4-03.1 немає DynamoDB TTL, scheduled Lambda,
AWS Backup lifecycle або іншої інфраструктури cleanup. Дотримання строку
залежить від ручної процедури та дисципліни maintainer-ів.

DynamoDB TTL, якщо його буде додано пізніше, є eventual-deletion механізмом і
не замінює негайне видалення на вимогу. Додавання TTL потребує окремого
схвалення, зміни schema/handler-ів і тестів.

## 12. Export і recovery runbook (майбутня процедура)

Цей runbook описує майбутні окремо схвачені операції. У P4-03.1 він **не
виконувався** і не перевірявся на задеплоєних AWS-ресурсах. Скрипти, додаткові
AWS-ресурси, нові IAM-права або S3 bucket не створюються.

### 12.1. Preflight

1. Перевірити identity та регіон:

   ```bash
   aws sts get-caller-identity --profile structlab-dev
   aws configure get region --profile structlab-dev
   ```

   Очікуваний account — `677339799150`, регіон — `eu-north-1`. Якщо хоч одне
   значення відрізняється, зупинитися.

2. Перевірити stack і таблицю. Назву таблиці генерує CDK, тому її не можна
   вгадувати. Використати AWS Console або окремо схвалений read-only CLI-запит
   до `StructLabBackendStack-dev`; зафіксувати table name, ARN і region.
   Перевірити, що ARN належить цільовому account/region, а table name
   відповідає логічному ресурсу `StudentsTable` у стеку (через logical
   resource ID, tags або stack resources).

3. Зафіксувати письмове схвалення: environment, stack, table, operator, обсяг
   експорту, місце зберігання, власник ключа шифрування і дата видалення.
   Окреме схвалення потрібне для export, restore і будь-якої destructive
   operation.

### 12.2. Пауза записів

- Для узгодженого експорту зупинити тестові клієнти та скоординувати freeze
  записів.
- Публічний `POST /students` не має maintenance mode або write-lock. Навіть
  після зупинки клієнтів зовнішній клієнт може продовжити запис.
- `Scan` не є snapshot і не гарантує isolation під час конкурентних записів.
  Якщо потрібна сувора узгодженість, потрібен окремий механізм, який у
  P4-03.1 не створюється.

### 12.3. Paginated Scan export

- Читати таблицю сторінками через `Scan` з `Limit` і
  `ExclusiveStartKey`/`LastEvaluatedKey`.
- Продовжувати, доки `LastEvaluatedKey` не стане відсутнім.
- Використовувати DynamoDB JSON із типами (`S`, `N`, `BOOL`, `NULL`, `M`, `L`
  тощо). Не перетворювати item на довільний plain JSON і не втрачати типи.
- Зберігати `studentId` без змін; не генерувати нові UUID.
- `ConsistentRead` можна використовувати для окремих сторінок, але він не
  створює snapshot між сторінками і може збільшити споживання read capacity.
- Не використовувати `ProjectionExpression`, який приховує потрібні поля, і не
  змішувати різні набори полів між сторінками.

### 12.4. Перевірка повноти та цілісності

- Порахувати items у всіх сторінках і перевірити відсутність дублікатів
  `studentId`.
- Перевірити наявність і типи чотирьох полів, формат UUID v4 і валідність
  `createdAt`.
- Порівняти кількість із контрольним підрахунком або тестовим restore.
  Контрольний підрахунок теж може бути неузгодженим, якщо під час нього є
  записи.
- Обчислити checksum архіву; зберігати його окремо від даних, щоб перевіряти
  цілісність під час restore.
- За можливості виконати тестовий restore у порожню staging-таблицю та
  порівняти вибірку або всі записи.

### 12.5. Шифрування та зберігання

- Зашифрувати експорт at rest **до** збереження у постійному місці. Ключ
  зберігати окремо від даних і з іншим набором доступу.
- Зберігати експорт поза Git-репозиторієм і поза AWS-акаунтом.
- Доступ — лише для вповноважених maintainer-ів; не надсилати експорт у chat,
  email, публічні сховища або shared directories.
- Позначити експорт датою створення, датою видалення і власником. Не додавати
  ПІБ у назву файлу або metadata.
- Максимальний строк зберігання експорту — 30 днів або до завершення
  тестування, якщо раніше.
- Повторний export не скидає 30-денний строк: він рахується від `createdAt`
  оригінального запису.
- Якщо експорт містить кілька записів, застосовується найраніший відповідний
  deletion deadline.
- Export retention не може продовжувати retention оригінальних записів;
  записи, які досягли або перевищили свій retention deadline, не включаються в
  експорт для restore.

### 12.6. Restore

1. Перевірити account, region, stack і target table. За замовчуванням
   відновлювати лише в перевірену **порожню** таблицю в тому самому
   account/region. Не відновлювати в production, активну dev-таблицю або
   non-empty таблицю без окремого схвалення.
2. За можливості зупинити інші записи в target-таблицю на час restore.
3. Перед restore перевірити checksum експорту.
4. Не відновлювати записи, які досягли або перевищили свій retention deadline
   (30 днів від `createdAt` або завершення тестування). Restore не змінює
   `createdAt` і не продовжує retention.
5. `PutItem` і `BatchWriteItem` можуть перезаписати наявні записи. Якщо
   потрібно запобігти overwrite, використовувати conditional `PutItem` з
   `attribute_not_exists(studentId)`.
6. `BatchWriteItem` не підтримує per-item condition expressions.
7. Відновлення в non-empty таблицю потребує окремого схвалення та
   collision-handling strategy: визначити, які записи перезаписуються, які
   пропускаються і як перевіряється результат.
8. Для `BatchWriteItem` перевіряти `UnprocessedItems` і застосовувати bounded
   retries with backoff. Якщо failures persist — зупинити restore і повідомити
   про частковий стан; не приховувати помилку нескінченними повторами.
9. Після restore порахувати записи, перевірити ключі, поля, типи й вибірку
   значень; переконатися, що зайвих або втрачених items немає.
10. Не перестворювати таблицю автоматично; проблеми restore вирішуються
    окремо схваленим ручним recovery.

### 12.7. Очищення

- Видалити тимчасові plaintext-файли одразу після завершення export/restore.
- Після 30 днів або завершення тестування безпечно видалити експорт і ключ
  доступу; перевірити, що копій не залишилося.
- Зафіксувати дату, оператора й факт видалення без ПІБ і секретів.

### 12.8. Обмеження

- `Scan` **не є point-in-time backup** і не забезпечує snapshot isolation.
  Під час конкурентних записів сторінки можуть містити неузгоджені, повторні
  або пропущені items.
- Runbook не замінює PITR, AWS Backup або transaction-level consistency.
- Процедура не перевірена на задеплоєних AWS-ресурсах; це accepted limitation
  P4-03.1.

### 12.9. Recovery scenarios

- **Normal recovery within the current approved AWS development account.**
  Використовувати зовнішній export і restore у перевірену порожню або схвалену
  таблицю в account `677339799150`, region `eu-north-1`, після окремого
  схвалення. Це основний сценарій цього runbook.
- **Recovery after Free Plan expiration or loss of access to the original
  account.** In-account ресурси, зокрема DynamoDB і Cognito, можуть бути
  недоступними; PITR/backups у акаунті не є recovery strategy. Відновлення може
  потребувати окремо схваленого replacement dev environment. Цей документ
  **не дає дозволу** на deployment в інший AWS account або на Paid Plan upgrade.
- External export preserves student records, але не повний AWS environment: він
  не містить Cognito users, app client, групу `teachers`, IAM, API Gateway,
  Lambda, CloudFormation/CDK state або інші ресурси. Cognito recovery залежить
  від retained User Pool: users можуть зберегтися, але client, група й membership
  можуть потребувати повторного створення та перевірки. Це потребує окремо
  схваленої процедури; автоматичних recovery scripts немає.

## 13. DynamoDB і Cognito lifecycle protection, deletion protection і rollback

### 13.1. Поточний стан

Локально синтезована конфігурація P4-03.2 (AWS deploy не виконувався):

| Параметр | Поточний стек |
| --- | --- |
| `RemovalPolicy` | `DESTROY` |
| Deletion protection | увімкнено |
| Max on-demand read | 25 RRU/s |
| Max on-demand write | 25 WRU/s |
| Encryption | AWS managed key |
| PITR / AWS Backup / TTL | немає (deferred) |

### 13.2. Що робить і чого не робить deletion protection

- Захищає таблицю від `DeleteTable` через console, CLI або CloudFormation.
- **Не є backup**: не запобігає `DeleteItem`, `UpdateItem`, перезапису через
  `PutItem`, логічним помилкам або пошкодженню даних.
- Не дає point-in-time recovery і не зберігає копію даних після вимкнення
  захисту та видалення таблиці.
- Не захищає від втрати доступу до AWS-акаунта.

### 13.3. Stack deletion і rollback

- Локально синтезована конфігурація P4-03.2 має `RemovalPolicy.DESTROY` і
  увімкнений deletion protection. CloudFormation не може видалити таблицю, доки
  захист не вимкнено, тому видалення stack може завершитися помилкою.
- Rollback, який вимагає видалення або заміни таблиці, також може бути
  заблокований deletion protection.
- Це очікуваний запобіжник. Не вимикайте захист автоматично і не додавайте
  обхідні шляхи в CDK.
- Вимкнення deletion protection потребує окремого схвалення. Воно не видаляє
  таблицю чи записи, але дозволяє подальше авторизоване видалення таблиці, яке
  знищить збережені записи студентів.
- Невдалий початковий deploy може залишити stack у failed state і потребувати
  окремо схваленого ручного recovery.
- Ніколи не видаляйте і не перестворюйте таблицю автоматично, щоб “обійти”
  помилку deployment або rollback.

### 13.4. Порядок destructive operation

1. Зробити export і перевірити його повноту.
2. Переконатися, що export зашифрований і зберігається поза акаунтом.
3. Отримати окреме схвалення на destructive operation.
4. Лише після цього вимикати deletion protection і виконувати авторизоване
   видалення таблиці або `cdk destroy`.
5. Після операції перевірити фактичний стан ресурсів і зафіксувати результат.

### 13.5. On-demand throughput limits

- Максимум on-demand read — **25 RRU/s**, write — **25 WRU/s**.
- Це request units, а не гарантована кількість API-запитів. Споживання залежить
  від розміру item, типу операції та read consistency.
- `Scan` може споживати кілька read request units за один API-запит.
- Ліміти best-effort: burst capacity може тимчасово перевищувати їх.
- Це не per-user quotas і не жорсткі spending caps.
- API Gateway throttling (`10 req/s`, burst `20`) і Lambda concurrency — окремі
  контролі.
- DynamoDB throttling може проявлятися як наявні application error responses.
  `POST /students` не можна автоматично retry-ити, бо idempotency не
  реалізована. Існуюча AWS SDK retry behavior не змінюється.
- Локальний synth підтверджує конфігурацію, але не фактичну поведінку під
  навантаженням; throughput і throttling у AWS не тестувалися.

### 13.6. Cognito User Pool lifecycle

Локально синтезована конфігурація P4-03.3 (AWS deploy не виконувався):

| Ресурс | Logical ID | Deletion protection | DeletionPolicy | UpdateReplacePolicy |
| --- | --- | --- | --- | --- |
| User Pool | `TeachersUserPoolA87A0CBA` | `ACTIVE` | `Retain` | `Retain` |
| App Client | `TeachersUserPoolTeachersAppClient7A8BA630` | не застосовується | не задано (типова — `Delete`) | не задано (типова — `Delete`) |
| Група `teachers` | `TeachersUserPoolTeachersGroupABBE489E` | не застосовується | не задано (типова — `Delete`) | не задано (типова — `Delete`) |

- `RemovalPolicy.RETAIN` зберігає User Pool, коли CloudFormation прибирає його з
  management під час видалення stack. Це не блокує явний `DeleteUserPool`.
- Cognito deletion protection блокує видалення User Pool, доки захист
  увімкнений. Вимкнення захисту саме по собі не видаляє pool або users; воно
  лише дозволяє подальше авторизоване видалення. Після успішного видалення pool
  зникає, а його users не можуть увійти.
- CloudFormation stack termination protection — окремий stack-level контроль.
  Він **не ввімкнений** і не замінює `RETAIN` або Cognito deletion protection.
- Вимкнення deletion protection, deactivation користувачів і видалення User Pool
  потребують окремого схвалення.
- Deletion protection не захищає окремих users від видалення або зміни, не є
  backup і не захищає від втрати доступу до AWS-акаунта.

Після успішного видалення stack retained User Pool може залишитися поза
CloudFormation management, а users — у ньому. App Client і група `teachers`
явного `RETAIN` не мають, тому можуть бути видалені; membership і client
configuration не можна вважати збереженими. Новий deployment не перевикористовує
retained pool автоматично і створює нові Cognito-ресурси; новий client може
вимагати повторної автентифікації.

Recovery потребує окремо схваленої процедури: імпорт або явне посилання на
retained pool, повторне створення client і групи, відновлення складу `teachers`,
оновлення frontend (`UserPoolId`, `UserPoolClientId`) і перевірка authorization.
Автоматичних import/migration/account recreation/recovery scripts немає.

Retained resources можуть залишитися й після failed deployment або rollback.
Звичайне успішне видалення stack не гарантоване, доки DynamoDB deletion
protection залишається увімкненим (розділ 13.3).

### 13.7. Cognito token security

Локально синтезована конфігурація P4-03.4 (AWS deploy не виконувався):

| Параметр CloudFormation | Значення | Примітка |
| --- | --- | --- |
| `AccessTokenValidity` | `15` | `TokenValidityUnits.AccessToken: minutes` |
| `RefreshTokenValidity` | `10080` | 7 днів; `TokenValidityUnits.RefreshToken: minutes` |
| `IdTokenValidity` | відсутній | Cognito default — 60 хвилин, не змінювався |
| `EnableTokenRevocation` | `true` | явно увімкнено |
| `RefreshTokenRotation` | відсутній | rotation вимкнено |
| `ExplicitAuthFlows` | `ALLOW_USER_SRP_AUTH`, `ALLOW_REFRESH_TOKEN_AUTH` | без змін |
| `GenerateSecret` | `false` | публічний client без secret |
| `AllowedOAuthFlowsUserPoolClient` | `false` | OAuth/Hosted UI вимкнено |

`refreshTokenValidity: Duration.days(7)` у CDK L2 синтезується як 10080 хвилин,
а не як `7` з одиницею `days`. Це та сама 7-денна тривалість. CloudFormation
overrides не використовувалися.

Обмеження та поведінка:

- Token revocation має бути увімкнений для App Client; у цій конфігурації він
  увімкнений явно.
- Відкликання refresh token може унеможливити його подальше використання.
  Конкретна поведінка залежить від Cognito і клієнтського flow.
- Revocation **не гарантує** негайного відхилення вже виданого й не простроченого
  JWT на рівні API Gateway JWT authorizer. Authorizer перевіряє підпис, issuer,
  audience і строк дії, але не звертається до revocation list.
- Коротший 15-хвилинний access token зменшує максимальне вікно, протягом якого
  такий token може залишатися дійсним.
- Frontend authentication і token-refresh logic у P4-03.4 не змінювалися.
  Існуючу frontend-інтеграцію треба перевірити окремо до deployment.
- Після завершення refresh token користувачу може знадобитися повторний sign-in.
- Зменшення refresh token validity до 7 днів не скорочує заднім числом уже видані
  refresh tokens; нова тривалість застосовується до токенів, виданих після
  deployment нової конфігурації.
- Локальний synth підтверджує лише конфігурацію, а не фактичну Cognito
  authentication, expiration або revocation поведінку.
- На момент P4-03.4 стек мав 25 ресурсів; P4-04 додає 7 ресурсів, поточний
  synth — 32.

### 13.8. Cognito account security

Локально синтезована конфігурація P4-03.5 (AWS deploy не виконувався):

| Параметр CloudFormation | Значення | Примітка |
| --- | --- | --- |
| `Policies.PasswordPolicy.MinimumLength` | `12` | без змін |
| `Policies.PasswordPolicy.RequireLowercase` | `true` | без змін |
| `Policies.PasswordPolicy.RequireUppercase` | `true` | без змін |
| `Policies.PasswordPolicy.RequireNumbers` | `true` | без змін |
| `Policies.PasswordPolicy.RequireSymbols` | `true` | без змін |
| `Policies.PasswordPolicy.PasswordHistorySize` | `5` | нове |
| `Policies.PasswordPolicy.TemporaryPasswordValidityDays` | `3` | нове |
| `AccountRecoverySetting.RecoveryMechanisms` | `[{ Name: admin_only, Priority: 1 }]` | self-service recovery вимкнений |
| `UserPoolClient.PreventUserExistenceErrors` | `ENABLED` | нове |

Обмеження та поведінка:

- Останні п'ять паролів не можна повторно використати, коли Cognito застосовує
  налаштовану history policy.
- Зміна не скидає наявні паролі автоматично і не переписує password history
  заднім числом.
- Temporary password validity — 3 дні. Прострочені temporary credentials
  потребують втручання адміністратора.
- `AccountRecovery.NONE` вимикає Cognito self-service password recovery.
  Викладачі мають звертатися до авторизованого адміністратора.
- Адміністратор потребує відповідних permissions і окремо затвердженої
  процедури recovery. Administrative recovery API, frontend recovery UI і
  автоматичні account-management scripts не реалізовані.
- `PreventUserExistenceErrors: ENABLED` зменшує розкриття інформації про
  наявність акаунта, але не гарантує захист від усіх методів enumeration.
- Існуюча frontend-обробка помилок може потребувати перевірки.
- Реальні Cognito login, password reset, temporary-password expiry і frontend
  recovery flow не тестувалися.
- Локальний synth підтверджує лише конфігурацію, а не фактичну поведінку AWS.
- На момент P4-03.5 стек мав 25 ресурсів; P4-04 додає 7 ресурсів, поточний
  synth — 32.

## 14. AWS Free Plan і cost constraints

- Dev-середовище тимчасове й призначене лише для розробки.
- Закінчення AWS Free Plan або вичерпання credits може обмежити доступ до
  ресурсів акаунта.
- In-account ресурси, зокрема DynamoDB і Cognito, **не є постійною стратегією
  recovery**: після втрати доступу до акаунта вони можуть стати недоступними.
- Сценарії normal recovery і recovery після втрати доступу розділені в
  розділі 12.9. Replacement environment потребує окремого схвалення; документ
  не дає дозволу на deployment в інший акаунт або Paid Plan upgrade.
- Потрібні export-и треба створювати до втрати доступу.
- DynamoDB storage, reads і writes, а також ручні export/restore можуть
  витрачати AWS credits.
- On-demand limits 25 RRU/s і 25 WRU/s не є hard spending caps і не гарантують
  нульового споживання credits; вони обмежують request units best-effort.
- Cognito Essentials — затверджений tier. AWS публікує free allowance
  **10 000 MAU** для eligible direct authentication; eligibility і фактичний
  billing конкретного акаунта треба перевірити до deployment. Retained User Pool
  і users залишаються subject to AWS account lifecycle і applicable pricing;
  credits і free allowances не є необмеженими.
- P4-03.3, P4-03.4 і P4-03.5 не вмикають Cognito Plus, advanced security/threat
  protection, SMS або email MFA, managed login/Hosted UI, OAuth flows, Cognito
  domains, зовнішні identity providers, Lambda triggers, custom messaging,
  customer-managed KMS keys або SNS/SES infrastructure.
- P4-03.1–P4-03.5 не додають PITR, AWS Backup, customer-managed KMS keys, WAF,
  budgets або іншу платну інфраструктуру.
- Paid Plan upgrade не передбачений.
- AWS credits не є необмеженим безкоштовним використанням. Водночас документ не
  наводить цінових гарантій: фактичне споживання залежить від акаунта, регіону,
  обсягу даних і майбутніх змін AWS.
- Мета «нуль реальних грошових витрат» є проєктним обмеженням, а не гарантією
  відсутності будь-якого списання credits.

### 14.1. Observability (P4-04)

- Три explicit CloudWatch Log Groups для Lambda мають 7-day retention і
  `RemovalPolicy.DESTROY`. Видалення відповідного CloudFormation resource
  видаляє історію log group.
- Чотири standard-resolution alarms: `Errors` для health, create-student і
  list-students Lambda та `5xx` для HTTP API (`AWS/ApiGateway`, dimensions
  `ApiId` і `Stage`).
- Alarm-и не мають SNS, email subscriptions, alarm actions або automatic
  notifications. Стан перевіряється вручну в CloudWatch.
- Немає AWS Budgets resources, dashboards, custom metrics, detailed API Gateway
  metrics, high-resolution metrics, додаткових logging services або змін
  throttling/Lambda concurrency.
- CloudWatch Logs ingestion/storage і standard alarms можуть витрачати AWS
  credits після free allowance. Нульова вартість не гарантується.
- Логи не повинні містити ПІБ студентів, request bodies, токени або інші
  чутливі дані; logging payloads не змінювалися.
- Перед deployment обов'язково перевірити AWS Free Plan, Billing і credits,
  CloudWatch quotas та актуальні Lambda/API quotas. Рекомендований ручний AWS
  Budget перевіряється після окремого схвалення; budget resource у стеку
  відсутній.

## 15. Future production requirements (out of scope)

Наступні теми не входять у P4-03.1–P4-03.6 або P4-04 і потребують окремого
проєктування, privacy/security review і схвалення:

- обробка реальних персональних даних студентів;
- production retention та erasure policy;
- production backup і disaster recovery;
- production removal/replacement policy;
- формальний access auditing;
- сильніша автентифікація викладачів і MFA;
- повний production privacy/security review.

Поточний dev-стек не можна використовувати як production-середовище для
реальних студентських даних.
