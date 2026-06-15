# CageWiki

> 让复杂文档无缝接入 RAG 管线 — 基于 Wiki.js 深度定制的文档知识库平台

---

## 背景

2025 年以来，大模型在企业场景的落地明显加速，RAG（检索增强生成）几乎成了标配架构。但一个尴尬的事实是：**大部分企业的核心知识仍然锁在 Word 和 PDF 里**，而将这类文档接入 RAG 管线，远比想象中困难。

### 真实痛点

**1. 文档体量远超模型上下文窗口**

一份机械产品手册动辄 800-2000 页，一份培训课件包可能含数百张高清图纸。直接塞给大模型？上下文窗口根本装不下。即使模型支持 1M tokens，成本也高得离谱 — 每次对话都要把整本手册重新编码一遍。

**2. 图片是大模型的盲区**

技术图纸、架构图、数据报表、现场照片 — 这些图片承载了文档中至少 40% 的关键信息。大多数 PDF 解析工具只能提取文本，图片要么被丢弃，要么沦为 base64 字符串塞进 Markdown 里，导致文件膨胀到不可维护。更致命的是：RAG 检索时根本搜不到图片内容，大模型看到的永远是残缺的文档。

**3. 格式转换损毁严重**

Word → PDF → 文本提取，每一步都在丢失结构。表格变成混乱的字符堆砌，多级标题被压平，列表缩进消失。一份精心排版的文档经过这条链路后，变成了一堆难以理解的文本碎片。

**4. 缺乏可编程的接入方式**

大多数文档管理平台只提供 Web 界面上传，无法嵌入自动化流程。当你需要批量处理数百份文档并定时同步到 RAG 知识库时，手动上传完全不现实。

---

## CageWiki 做了什么

CageWiki 在开源 Wiki.js 2.0 的基础上，新增了三条核心能力，将「复杂文档 → 结构化 Markdown + 完整 URL 图片 → RAG 就绪」这条链路彻底打通：

```
复杂文档（Word/DOCX，数百 MB，含大量图片）
        │
        ▼
   ┌─────────────────────────────────┐
   │           CageWiki               │
   │                                  │
   │  ┌─ 文本解析 ─────────────────┐  │
   │  │ Pandoc / mammoth 双引擎    │  │
   │  │ 保留标题/表格/列表结构     │  │
   │  └────────────────────────────┘  │
   │                                  │
   │  ┌─ 图片管线 ─────────────────┐  │
   │  │ 自动提取 → 资源库存储      │  │
   │  │ 生成完整 HTTP URL          │  │
   │  │ SHA1 去重，同名不复传      │  │
   │  └────────────────────────────┘  │
   │                                  │
   │  ┌─ API 管道 ─────────────────┐  │
   │  │ POST /api/import/word      │  │
   │  │ POST /api/import/upload-img│  │
   │  │ GET  /api/import/status    │  │
   │  └────────────────────────────┘  │
   │                                  │
   │  输出：标准 Markdown              │
   │  图片： ![](https://domain/...)  │
   └─────────────────────────────────┘
        │
        ▼
   RagFlow / Dify / FastGPT
   （切块 → 向量化 → 检索 + 图片渲染）
```

完成后，RAG 平台拿到的是一份**结构化完整、图片可渲染、可直接切块向量化**的 Markdown 文档，而不是一堆丢失了图片和格式的文本碎片。

---

## 三大核心能力

### 一、图片自动转存为完整域名 URL

**CageWiki 最核心的差异化能力。**

文档中的每一张内嵌图片都会被自动提取、上传至平台资源库，并在输出的 Markdown 中替换为**带域名的完整 HTTP URL**：

```markdown
✅  CageWiki 输出：
![](https://wiki.your-company.com/import_1718400000_a1b2c3.png)

❌  常见工具输出：
![](data:image/png;base64,iVBORw0KGgo...（数千行 base64）
```

这样做的好处：

- **Markdown 体积可控**：一个含 100 张图片的文档，Markdown 只有几十 KB，而非几十 MB
- **RAG 检索可用**：切块后的文本干净、可向量化，图片 URL 在检索结果中正常渲染
- **图片可复用**：SHA1 去重机制，同一张图片出现在多个文档中只存一份，重复引用直接返回已有 URL
- **跨平台访问**：生成的 URL 是标准 HTTP 链接，任何下游系统都能直接读取，不依赖特定文件路径
- **自动识别域名**：通过 HTTP 请求的 `Host` / `X-Forwarded-Host` 头自动拼合正确域名，不需要硬编码

### 二、Word 一键上传（.docx → Markdown）

编辑器内置导入按钮，上传 .docx 文件后自动完成格式转换，零手动操作。

- **双引擎策略，按场景切换**：
  - 服务器已安装 Pandoc → 优先调用，转换质量最高
  - 无 Pandoc → 自动降级为 mammoth.js（纯 Node.js 实现，零额外安装）
- 完整保留文档结构：多级标题、粗体/斜体、有序/无序列表、嵌套表格
- 文档内嵌图片自动走「能力一」的图片转存管线，全流程自动完成
- 支持 **600MB+ 超大文件**上传，满足含大量高清图纸的培训课件、产品手册等场景

### 三、API 管道上传

提供完整的 REST API，支持程序化批量接入，可作为 CI/CD 或数据处理管线的上游节点。

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/import/word` | POST | 上传 Word 文档，返回结构化 Markdown |
| `/api/import/upload-image` | POST | 上传图片，返回完整 HTTP URL |
| `/api/import/create-page` | POST | 将 Markdown 创建为知识库页面并持久化 |
| `/api/import/status` | GET | 查询导入任务状态 |

典型使用场景：编写脚本定时扫描文件服务器 → 调用 API 批量导入 → 输出的 Markdown 自动同步到 RagFlow 知识库 → 大模型始终消费最新文档。

---

## 技术栈

| 层 | 技术选型 |
|----|----------|
| 基座 | Wiki.js 2.0 |
| 后端 | Node.js + Express + GraphQL |
| 前端 | Vue 2 + Vuetify |
| 数据库 | SQLite（默认，零配置即可运行） |
| 文档解析 | Pandoc（首选）/ mammoth.js（兜底） |
| 图片处理 | cheerio + multer |
| 文件上限 | 600MB（可配置） |
| 许可证 | AGPL-3.0（继承自 Wiki.js） |

---

## 快速开始

### 环境要求

- Node.js ≥ 16（推荐 18+）
- 无需额外数据库 — SQLite 开箱即用
- （可选）安装 [Pandoc](https://pandoc.org/) 以获得最佳 Word 转换质量

### 安装运行

```bash
# 克隆仓库
git clone https://github.com/ZhangYGA/CageWiki.git
cd CageWiki

# 安装依赖
npm install --legacy-peer-deps

# 复制配置文件
cp config.sample.yml config.yml

# 启动服务
node server
```

浏览器访问 `http://localhost:3000`，首次进入将自动跳转初始化向导，按提示创建管理员账户后即可使用。

### 部署打包

```bash
tar czvf cagewiki-deploy.tar.gz \
  --exclude='data' \
  --exclude='.git' \
  --exclude='node_modules/.cache' \
  --exclude='*.log' \
  .
```

解压到目标服务器，运行 `node server` 即可。

---

## 适用场景

- **工业制造**：产品手册、维修指南、图纸文档 → 结构化知识库 → 现场工程师 AI 问答
- **教育培训**：培训课件、教材文档 → RAG 知识库 → 学员智能问答助手
- **法务合规**：合同文件、法规文档 → 可检索知识库 → 条款快速查询
- **企业 IT**：运维文档、技术规范 → API 批量导入 → 内部技术支持机器人

---

> **CageWiki = Complex Document → Structured Markdown + Image URLs → RAG Ready**
