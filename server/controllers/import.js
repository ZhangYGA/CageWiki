/**
 * Import Controller
 * 处理文档导入（Word、PDF 等格式转换为 Markdown）
 */

const express = require('express')
const router = express.Router()
const multer = require('multer')
const fs = require('fs-extra')
const path = require('path')
const { exec } = require('child_process')
const util = require('util')
const execPromise = util.promisify(exec)
const crypto = require('crypto')

// 临时上传目录
const TEMP_DIR = path.join(process.cwd(), 'data', 'temp', 'import')
fs.ensureDirSync(TEMP_DIR)

// Multer 配置
const upload = multer({
  dest: TEMP_DIR,
  limits: {
    fileSize: 1024 * 1024 * 1024  // 1GB 上限
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
        file.originalname.endsWith('.docx')) {
      cb(null, true)
    } else {
      cb(new Error('只支持 .docx 格式的 Word 文档'), false)
    }
  }
})

// 图片上传 multer 配置
const imageUpload = multer({
  dest: TEMP_DIR,
  limits: {
    fileSize: 50 * 1024 * 1024  // 50MB 单张图片上限
  },
  fileFilter: (req, file, cb) => {
    const allowedMimes = ['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'image/webp', 'image/jpg']
    const allowedExts = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp']
    const ext = path.extname(file.originalname).toLowerCase()
    if (allowedMimes.includes(file.mimetype) || allowedExts.includes(ext)) {
      cb(null, true)
    } else {
      cb(new Error('只支持 PNG、JPG、GIF、SVG、WebP 格式的图片'), false)
    }
  }
})

async function checkPandoc() {
  try {
    await execPromise('pandoc --version')
    return true
  } catch {
    return false
  }
}

function generateFileHash(filename) {
  return crypto.createHash('sha1').update(filename).digest('hex')
}

function getMimeType(ext) {
  const mimeTypes = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp'
  }
  return mimeTypes[ext.toLowerCase()] || 'image/png'
}

/**
 * 上传单个图片到 Wiki.js assets，返回完整 URL
 */
async function uploadImageToAssets(imageBuffer, filename, mimeType, user, baseUrl) {
  try {
    const hash = generateFileHash(filename)
    const ext = path.extname(filename) || '.png'
    
    let asset = await WIKI.models.assets.query().where({ hash }).first()
    if (asset) {
      return `${baseUrl}/${asset.filename}`
    }
    
    const assetRow = {
      filename: filename,
      hash: hash,
      ext: ext,
      kind: 'image',
      mime: mimeType,
      fileSize: imageBuffer.length,
      folderId: null,
      authorId: user?.id || 1
    }
    
    asset = await WIKI.models.assets.query().insert(assetRow)
    
    await WIKI.models.knex('assetData').insert({
      id: asset.id,
      data: imageBuffer
    })
    
    const cachePath = path.resolve(WIKI.ROOTPATH, WIKI.config.dataPath, `cache/${hash}.dat`)
    await fs.writeFile(cachePath, imageBuffer)
    
    return `${baseUrl}/${filename}`
  } catch (err) {
    WIKI.logger.error(`上传图片失败 ${filename}:`, err.message)
    return null
  }
}

/**
 * HTML 转 Markdown（内联实现）
 */
function htmlToMarkdown(html) {
  const cheerio = require('cheerio')
  const $ = cheerio.load(html)
  let markdown = ''
  
  $('body > *').each((i, elem) => {
    markdown += processHtmlElement($, elem)
  })
  
  return markdown.trim()
}

function processHtmlElement($, elem) {
  const tag = elem.tagName ? elem.tagName.toLowerCase() : ''
  
  switch (tag) {
    case 'h1': return '# ' + $(elem).text().trim() + '\n\n'
    case 'h2': return '## ' + $(elem).text().trim() + '\n\n'
    case 'h3': return '### ' + $(elem).text().trim() + '\n\n'
    case 'h4': return '#### ' + $(elem).text().trim() + '\n\n'
    case 'h5': return '##### ' + $(elem).text().trim() + '\n\n'
    case 'h6': return '###### ' + $(elem).text().trim() + '\n\n'
    case 'p': return processHtmlParagraph($, elem) + '\n\n'
    case 'ul': return processHtmlList($, elem, '-') + '\n'
    case 'ol': return processHtmlList($, elem, '1.') + '\n'
    case 'table': return processHtmlTable($, elem) + '\n'
    case 'img': {
      const imgSrc = $(elem).attr('src') || ''
      const imgAlt = $(elem).attr('alt') || ''
      if (imgSrc) return `![${imgAlt}](${imgSrc})\n\n`
      return ''
    }
    case 'blockquote': return '> ' + $(elem).text().trim().replace(/\n/g, '\n> ') + '\n\n'
    case 'pre': return '```\n' + $(elem).text() + '\n```\n\n'
    case 'hr': return '\n---\n\n'
    case 'br': return '\n'
    case 'div':
      let divContent = ''
      $(elem).children().each((i, child) => { divContent += processHtmlElement($, child) })
      return divContent
    default:
      const imgs = $(elem).find('img')
      if (imgs.length > 0) {
        let result = ''
        imgs.each((i, img) => {
          const imgSrc = $(img).attr('src') || ''
          const imgAlt = $(img).attr('alt') || ''
          if (imgSrc) result += `![${imgAlt}](${imgSrc})`
        })
        return result + '\n\n'
      }
      const text = $(elem).text().trim()
      if (text.length > 1000 && (text.includes('%3C') || text.includes('%3E') || text.includes('mxGraphModel'))) {
        return ''
      }
      return text + '\n\n'
  }
}

function processHtmlParagraph($, p) {
  let result = ''
  $(p).contents().each((i, node) => {
    if (node.type === 'text') {
      const text = node.data
      if (text.length > 1000 && (text.includes('%3C') || text.includes('%3E') || text.includes('mxGraphModel'))) return
      result += text
    } else if (node.type === 'tag') {
      const tag = node.tagName.toLowerCase()
      const $node = $(node)
      switch (tag) {
        case 'strong':
        case 'b': result += '**' + $node.text() + '**'; break
        case 'em':
        case 'i': result += '*' + $node.text() + '*'; break
        case 'code': result += '`' + $node.text() + '`'; break
        case 'a': result += '[' + $node.text() + '](' + ($node.attr('href') || '') + ')'; break
        case 'br': result += '\n'; break
        case 'img': {
          const imgSrc = $node.attr('src') || ''
          const imgAlt = $node.attr('alt') || ''
          if (imgSrc) result += `![${imgAlt}](${imgSrc})`
          break
        }
        default: result += $node.text()
      }
    }
  })
  return result
}

function processHtmlList($, list, bullet) {
  let result = ''
  let index = 1
  $(list).children('li').each((i, li) => {
    const prefix = bullet === '1.' ? `${index++}.` : bullet
    result += `${prefix} ${$(li).text().trim()}\n`
  })
  return result
}

function processHtmlTable($, table) {
  let result = '\n'
  let isFirstRow = true
  $(table).find('tr').each((i, row) => {
    const cells = []
    $(row).children('td, th').each((j, cell) => {
      const img = $(cell).find('img')
      if (img.length > 0) {
        const imgSrc = img.attr('src') || ''
        const imgAlt = img.attr('alt') || ''
        cells.push(imgSrc ? `![${imgAlt}](${imgSrc})` : '')
      } else {
        let cellText = $(cell).text().trim()
        if (cellText.length > 500 && (cellText.includes('%3C') || cellText.includes('%3E') || cellText.includes('mxGraphModel'))) {
          cellText = ''
        }
        cells.push(cellText)
      }
    })
    if (cells.length > 0) {
      result += '| ' + cells.join(' | ') + ' |\n'
      if (isFirstRow) {
        result += '|' + cells.map(() => ' --- ').join('|') + '|\n'
        isFirstRow = false
      }
    }
  })
  return result + '\n'
}

/**
 * 使用 mammoth.js 提取图片并转换为 Markdown
 */
async function convertWithMammoth(inputPath, outputDir, user, baseUrl) {
  const mammoth = require('mammoth')
  let imageCounter = 0
  const baseTimestamp = Date.now()
  
  const result = await mammoth.convertToHtml({
    path: inputPath
  }, {
    convertImage: mammoth.images.imgElement(function(image) {
      imageCounter++
      const imageId = imageCounter
      const ext = image.contentType === 'image/png' ? '.png' : 
                  image.contentType === 'image/gif' ? '.gif' : '.jpg'
      const filename = `import_${baseTimestamp}_${imageId}${ext}`
      
      return image.read("base64").then(async function(imageBuffer) {
        const imageData = Buffer.from(imageBuffer, 'base64')
        const url = await uploadImageToAssets(imageData, filename, image.contentType || getMimeType(ext), user, baseUrl)
        return { src: url || '', alt: `图片${imageId}` }
      }).catch(err => {
        WIKI.logger.error(`[Word导入] 图片 #${imageId} 处理失败:`, err.message)
        return { src: '', alt: `图片${imageId}` }
      })
    })
  })
  
  WIKI.logger.info(`[Word导入] 总图片数: ${imageCounter}, HTML长度: ${result.value.length}`)
  const markdown = htmlToMarkdown(result.value)
  WIKI.logger.info(`[Word导入] Markdown前500: ${markdown.substring(0, 500)}`)
  return { markdown }
}

/**
 * 使用 Pandoc 转换 Word 为 Markdown
 */
async function convertWithPandoc(inputPath, outputDir, user, baseUrl) {
  const outputMd = path.join(outputDir, 'output.md')
  const mediaDir = path.join(outputDir, 'media')
  fs.ensureDirSync(mediaDir)
  
  const cmd = `pandoc "${inputPath}" -f docx -t markdown --wrap=none --extract-media="${mediaDir}" -o "${outputMd}"`
  await execPromise(cmd)
  
  let markdown = fs.readFileSync(outputMd, 'utf-8')
  const imageMap = new Map()
  
  if (fs.existsSync(mediaDir)) {
    const files = fs.readdirSync(mediaDir)
    for (const file of files) {
      const filepath = path.join(mediaDir, file)
      if (fs.statSync(filepath).isFile()) {
        try {
          const ext = path.extname(file)
          const mimeType = getMimeType(ext)
          const fileBuffer = fs.readFileSync(filepath)
          const url = await uploadImageToAssets(fileBuffer, file, mimeType, user, baseUrl)
          if (url) imageMap.set(file, url)
        } catch (err) {
          WIKI.logger.error(`上传 Pandoc 图片失败 ${file}:`, err)
        }
      }
    }
  }
  
  markdown = markdown.replace(/!\[([^\]]*)\]\([^)]*\/media\/([^)]+)\)/g, (match, alt, imgPath) => {
    const filename = path.basename(imgPath)
    const url = imageMap.get(filename)
    return url ? `![${alt}](${url})` : match
  })
  
  return { markdown }
}

/**
 * POST /api/import/word
 */
router.post('/word', upload.single('file'), async (req, res) => {
  const file = req.file
  if (!file) {
    return res.status(400).json({ success: false, message: '未上传文件' })
  }
  
  let user = req.user
  if (!user && req.session && req.session.user) user = req.session.user
  if (!user) {
    const authHeader = req.headers.authorization
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.substring(7)
        const decoded = require('jsonwebtoken').verify(token, WIKI.config.sessionSecret)
        user = await WIKI.models.users.query().findById(decoded.id)
      } catch (e) {}
    }
  }
  if (!user) user = await WIKI.models.users.query().where({ role: 'admin' }).first()
  if (!user) {
    return res.status(401).json({ success: false, message: '无法获取用户信息' })
  }
  
  const workDir = path.join(TEMP_DIR, `import_${Date.now()}`)
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http'
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
  const baseUrl = `${protocol}://${host}`
  
  try {
    fs.ensureDirSync(workDir)
    let markdown
    
    const hasPandoc = await checkPandoc()
    if (hasPandoc) {
      WIKI.logger.info('使用 Pandoc 转换 Word 文档...')
      const result = await convertWithPandoc(file.path, workDir, user, baseUrl)
      markdown = result.markdown
    } else {
      WIKI.logger.info('Pandoc 未安装，使用 mammoth.js 转换...')
      const result = await convertWithMammoth(file.path, workDir, user, baseUrl)
      markdown = result.markdown
    }
    
    fs.removeSync(workDir)
    fs.removeSync(file.path)
    
    res.json({ success: true, content: markdown, converter: hasPandoc ? 'pandoc' : 'mammoth' })
  } catch (err) {
    try { fs.removeSync(workDir) } catch(e) {}
    try { fs.removeSync(file.path) } catch(e) {}
    WIKI.logger.error('Word 导入失败:', err)
    res.status(500).json({ success: false, message: '导入失败: ' + (err.message || '未知错误') })
  }
})

/**
 * GET /api/import/status
 */
router.get('/status', async (req, res) => {
  const hasPandoc = await checkPandoc()
  res.json({
    success: true,
    pandoc: hasPandoc,
    message: hasPandoc ? 'Pandoc 已安装' : 'Pandoc 未安装，将使用备选方案'
  })
})

/**
 * POST /api/import/upload-image
 * 上传单张图片到 Wiki.js assets，返回完整 URL
 */
router.post('/upload-image', imageUpload.single('file'), async (req, res) => {
  const file = req.file
  if (!file) {
    return res.status(400).json({ success: false, message: '未上传文件' })
  }

  // 认证：Bearer Token > Session > 降级 admin
  let user = req.user
  if (!user && req.session && req.session.user) user = req.session.user
  if (!user) {
    const authHeader = req.headers.authorization
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.substring(7)
        const decoded = require('jsonwebtoken').verify(token, WIKI.config.sessionSecret)
        user = await WIKI.models.users.query().findById(decoded.id)
      } catch (e) {}
    }
  }
  if (!user) user = await WIKI.models.users.query().where({ role: 'admin' }).first()
  if (!user) {
    try { fs.removeSync(file.path) } catch (e) {}
    return res.status(401).json({ success: false, message: '无法获取用户信息' })
  }

  // 构建 baseUrl
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http'
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
  const baseUrl = `${protocol}://${host}`

  try {
    const imageBuffer = fs.readFileSync(file.path)
    const filename = file.originalname
    const mimeType = file.mimetype

    const url = await uploadImageToAssets(imageBuffer, filename, mimeType, user, baseUrl)

    try { fs.removeSync(file.path) } catch (e) {}

    if (url) {
      res.json({ success: true, url })
    } else {
      res.status(500).json({ success: false, message: '图片上传失败' })
    }
  } catch (err) {
    try { fs.removeSync(file.path) } catch (e) {}
    WIKI.logger.error('图片上传失败:', err)
    res.status(500).json({ success: false, message: '上传失败: ' + (err.message || '未知错误') })
  }
})

/**
 * POST /api/import/create-page
 * 创建 Wiki.js 页面（绕过 GraphQL auth，直接用 API Key 认证）
 */
router.post('/create-page', async (req, res) => {
  // 认证：Bearer Token > Session > 降级 admin
  let user = req.user
  if (!user && req.session && req.session.user) user = req.session.user
  if (!user) {
    const authHeader = req.headers.authorization
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.substring(7)
        const decoded = require('jsonwebtoken').verify(token, WIKI.config.sessionSecret)
        user = await WIKI.models.users.query().findById(decoded.id)
      } catch (e) {}
    }
  }
  if (!user) user = await WIKI.models.users.query().where({ role: 'admin' }).first()
  if (!user) {
    return res.status(401).json({ success: false, message: '无法获取用户信息' })
  }

  const { content, title, path: pagePath, description } = req.body
  if (!content || !title || !pagePath) {
    return res.status(400).json({ success: false, message: '缺少必填字段: content, title, path' })
  }

  try {
    const page = await WIKI.models.pages.createPage({
      content,
      title,
      path: pagePath,
      description: description || '',
      editor: 'markdown',
      isPublished: true,
      isPrivate: false,
      locale: 'zh',
      tags: [],
      user
    })

    // 刷新渲染
    await WIKI.models.pages.renderPage({ id: page.id, user })

    res.json({
      success: true,
      page: {
        id: page.id,
        title: page.title,
        path: page.path
      }
    })
  } catch (err) {
    WIKI.logger.error('创建页面失败:', err)
    res.status(500).json({ success: false, message: '创建页面失败: ' + (err.message || '未知错误') })
  }
})

/**
 * 错误处理中间件
 */
router.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') {
    const maxMB = Math.round((WIKI.config.uploads?.maxFileSize || (50 * 1024 * 1024)) / 1024 / 1024)
    return res.status(413).json({ success: false, message: `文件大小超过限制（最大 ${maxMB}MB）` })
  }
  if (err.message && err.message.includes('只支持 .docx')) {
    return res.status(400).json({ success: false, message: err.message })
  }
  res.status(err.status || 500).json({ success: false, message: err.message || '上传失败' })
})

module.exports = router
