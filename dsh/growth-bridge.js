// GR 桥（2026-12-01，对照 Antigravity 版 server/growth-bridge.mjs 移植）
// ---------------------------------------------------------------------------
// 只读、零越权写盘、零 PII 外泄：
//   ① 读 GR（dsh-growth）内容主库里的「已发布/已复盘」合规文章，作为销售微信里顺手能发的干货弹药；
//   ② 客户来源/备注/流水里若带 LEAD-YYYYMMDD-NNN 线索编号，只读反查它来自 GR 哪篇内容、哪个钩子。
//
// 目录解析（按顺序，先存在先用）：
//   env `DSH_GROWTH_ROOT`（= 含 growth/ 的父目录，**不是** growth/ 本身）
//   → <销售数据目录>/../growth（GR 与 CRM 数据目录同级时的常规布局）
//   → <销售数据目录>/../../growth（GR 在工作区根、CRM 在子目录时）
//   找不到就静默返回空，**绝不抛错**、绝不影响销售插件主流程。
import fs from 'node:fs'
import path from 'node:path'
import { resolveDataDir } from './config.js'

function candidates() {
  const out = []
  const env = String(process.env.DSH_GROWTH_ROOT || '').trim()
  if (env) out.push(path.join(env, 'growth', '00_数据底座'))
  try {
    const dataDir = resolveDataDir()
    out.push(path.join(dataDir, '..', 'growth', '00_数据底座'))
    out.push(path.join(dataDir, '..', '..', 'growth', '00_数据底座'))
  } catch (e) { /* 配置没准备好：只靠 env */ }
  const seen = new Set()
  return out.filter((p) => {
    const k = path.resolve(p).toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

// 返回 GR 数据底座目录（不存在返回空串）
export function growthBaseDir() {
  for (const dir of candidates()) {
    try { if (fs.existsSync(dir)) return dir } catch (e) { /* 下一个 */ }
  }
  return ''
}

function readJsonSafe(file) {
  try {
    if (!file || !fs.existsSync(file)) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) { return null }
}

// 已发布/已复盘文章，按「行业匹配 → 选题词命中 → 有链接」打分，返回最多 limit 条（1-5）
export function getPublishedGrowthArticlesForSales({ query = '', industry = '', limit = 3 } = {}) {
  const baseDir = growthBaseDir()
  if (!baseDir) return []
  const tbl = readJsonSafe(path.join(baseDir, '内容主库.json'))
  const rows = Array.isArray(tbl && tbl['记录']) ? tbl['记录'] : []
  if (!rows.length) return []
  const pubRows = rows.filter((r) => r['状态'] === '已发布' || r['状态'] === '已复盘')
  if (!pubRows.length) return []
  const qTerms = String(query || '').toLowerCase().split(/[\s,，；;、]+/).filter((t) => t.length >= 2)
  const indStr = String(industry || '').trim()
  const scored = pubRows.map((r) => {
    let score = 10
    if (r['链接']) score += 5
    const topic = String(r['选题'] || '')
    const ind = String(r['目标行业'] || '')
    if (indStr && ind && (indStr.includes(ind) || ind.includes(indStr))) score += 4
    for (const qt of qTerms) if (topic.toLowerCase().includes(qt)) score += 3
    return {
      内容ID: r['内容ID'] || '', 平台: r['平台'] || '', 选题: topic,
      目标行业: ind, 状态: r['状态'] || '', 链接: r['链接'] || '', 发布日期: r['发布日期'] || '',
      score,
    }
  })
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, Math.max(1, Math.min(5, Number(limit) || 3)))
}

// 从来源/备注/流水里找 LEAD 编号，再回 GR 查它来自哪篇内容/哪个钩子
export function findLeadOriginByText({ source = '', note = '', logs = [] } = {}) {
  const texts = [source, note, ...(Array.isArray(logs) ? logs.map((l) => `${l.what || ''} ${l.react || ''}`) : [])]
    .map((s) => String(s || '')).join(' ')
  const m = texts.match(/LEAD-\d{8}-\d{3,}/i)
  if (!m) return null
  const leadId = m[0].toUpperCase()
  const baseDir = growthBaseDir()
  if (!baseDir) return { leadId, foundInGrowth: false }
  const leadTbl = readJsonSafe(path.join(baseDir, '线索台账.json'))
  const leadRows = Array.isArray(leadTbl && leadTbl['记录']) ? leadTbl['记录'] : []
  const hit = leadRows.find((r) => String(r['线索ID'] || '').toUpperCase() === leadId)
  if (!hit) return { leadId, foundInGrowth: false }
  const cTbl = readJsonSafe(path.join(baseDir, '内容主库.json'))
  const cRows = Array.isArray(cTbl && cTbl['记录']) ? cTbl['记录'] : []
  const cHit = cRows.find((r) => r['内容ID'] === hit['内容ID'] && (!hit['平台'] || r['平台'] === hit['平台']))
  return {
    leadId,
    foundInGrowth: true,
    内容ID: hit['内容ID'] || '',
    平台: hit['平台'] || '',
    钩子ID: hit['钩子ID'] || '',
    渠道: hit['渠道'] || '',
    选题: cHit ? (cHit['选题'] || '') : '',
    链接: cHit ? (cHit['链接'] || '') : '',
  }
}
