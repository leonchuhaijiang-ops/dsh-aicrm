// 人类话术引擎（2026-12-01，对照 Antigravity 版 server/human-script.mjs 移植）
// ---------------------------------------------------------------------------
// 目的：给「通话实时话术 / 作战卡 / 微信整段文案」提供**规则版**（不依赖模型的那一层）：
//   ① 只按真实身份与活跃卡点分流，不拿"通用销售模板"硬套；
//   ② 去 AI 味：清客服八股、去掉"作为您的专属顾问"这类禁用句式；
//   ③ 称呼走真实姓名规则（带称谓/复姓/微信网名噪音都处理），不确定就回落「您」；
//   ④ 只引用**公开跟进内容**（带内部留痕的流水一律不引用，避免把系统文字发给客户）；
//   ⑤ 资料库原话只作「备选切口」，且必须经过清洗（去标签、去占位、去杜撰称呼）。
//
// 纪律：
//   · 本文件**零出网、零落盘、零客户数据外发**：输入都是调用方已经拿到的只读数据；
//   · 不写死任何公司名/产品名：品牌从 aiPolicy().profile（设置向导里填的公司/产品）取，
//     没填就用中性说法（「我这边」「我们」），这样同事/开源用户不用改源码；
//   · 只产文字，绝不写库；写库一律回到 lib/sales-lib.js 的写入口。
import { aiPolicy } from './config.js'

// ---------------------------------------------------------------- 内部留痕识别
// 这些不是"跟客户聊过的内容"，是系统/补录/导出痕迹：一旦被当成"上次聊到…"引用，就是对着客户念内部台账。
const INTERNAL_WHAT_RE = /【|补录|导出|留痕|内部|系统自动|微信昵称|平台已购|CRM|无法接通|多次联系|申请加微信|待通过|智写ID|ID=|ID：|\d{6,}|原状态|录入：|从线索表|跟进人|合并[A-Z]+\d+|XS\d+|KH\d+|GW\d+/i
// 微信网名里的噪音词：带这些的多半不是真名，不能拿来当称呼
const NICKNAME_NOISE_RE = /山河|清风|明月|星空|阳光|岁月|静好|随缘|平安|幸福|快乐|梦想|奋斗|努力|微笑|淡然|简单|平凡|时光|流年|听风|看海|官方|客服|科技|咨询|公司|设计院|研究院|工作室|平台|中心/
// 复姓（称呼时优先整体取姓）
const COMPOUND_SURNAMES = ['欧阳', '司马', '上官', '诸葛', '东方', '独孤', '南宫', '慕容', '皇甫', '尉迟', '公孙', '长孙', '宇文', '司徒', '令狐', '夏侯']
// 需要一个字的"称谓"后缀（「张总」「李老师」）
const TITLE_RE = /(总|老师|工|院长|主任|处长|部长|经理|博士|教授|科长|局长|书记|所长|总监|主管)$/

// 客服八股：这些句式一看就是 AI/群发，必须清掉或替换
const FORBIDDEN_AI_PHRASES = [
  /作为您的专属顾问[，,]?/g,
  /一直没打扰您[，,]?/g,
  /发您备查[，,]?/g,
  /冒昧打扰[，,]?/g,
  /今天不催您拍板[，,]?/g,
  /我这边帮您(梳理|整理)一下[，,]?/g,
  /希望对您有所帮助[。！]?/g,
  /如有任何(问题|需要)[，,]?随时(联系|告知)我[。！]?/g,
  /感谢您的(信任|支持|配合)[。！]?/g,
  /祝您(工作顺利|生活愉快|商祺)[。！]?/g,
  /期待与您(合作|进一步沟通)[。！]?/g,
  /为了更好地(服务|了解)[，,]?/g,
  /请您(放心|知悉)[，,]?/g,
  /请问您(是否|有没有)[^。！？]{0,40}[？?]/g,
  /我们(非常|十分)(重视|珍惜)[^。！？]{0,30}[。！]?/g,
  /(亲|亲爱的)[，,]/g,
]

export function stripAiCliches(text) {
  let s = String(text == null ? '' : text)
  if (!s) return s
  for (const re of FORBIDDEN_AI_PHRASES) s = s.replace(re, '')
  // 句首冗余的「您好，您好，」只留一个
  s = s.replace(/^(您好[，,]\s*){2,}/, '您好，')
  // 全角空格/多余空白
  s = s.replace(/[ \t\u3000]{2,}/g, ' ').replace(/[，,]\s*[，,]/g, '，').trim()
  return s
}

// 称呼：只在"像真名"时用，否则回落「您」。
//   规则（对照参考实现）：空/匿名/未知 → fallback；带称谓且 ≤6 字 → 原名；
//   与微信网名相同且无称谓 → fallback；含网名噪音或 ≥4 字或不是 2-3 个纯中文 → fallback；复姓优先。
export function formatClientGreeting(profile = {}, fallback = '您') {
  const name = String((profile && (profile.contact || profile.name)) || '').replace(/[（(].*?[）)]/g, '').trim()
  const wechat = String((profile && profile.wechat) || '').trim()
  const bare = name.replace(/[\s·•.,，、/|-]/g, '')
  if (!bare || /匿名|未知|朋友|客户|用户|测试|示例/.test(bare)) return fallback
  const hasTitle = TITLE_RE.test(bare)
  if (hasTitle && bare.length <= 6) return bare
  if (wechat && wechat === name) return fallback
  if (NICKNAME_NOISE_RE.test(bare)) return fallback
  if (!/^[\u4e00-\u9fa5]{2,3}$/.test(bare)) return fallback
  for (const cs of COMPOUND_SURNAMES) if (bare.indexOf(cs) === 0) return cs + '老师'
  const surname = bare.slice(0, 1)
  return surname + '老师'
}

// 只引用"公开跟进内容"：命中内部留痕特征就返回空（宁可不引用，也不把系统文字发出去）
export function safePublicFollowWhat(lastLog) {
  if (!lastLog) return ''
  const what = String(lastLog.what || lastLog['沟通内容'] || '').trim()
  if (!what || INTERNAL_WHAT_RE.test(what)) return ''
  return what.slice(0, 36)
}

// 清洗资料库原话：去掉「话术｜」「【…】」这类标签，把杜撰称呼换成真实称呼，再过一遍去 AI 味
export function cleanQuoteText(quote, who) {
  let q = String(quote || '').trim()
  if (!q) return ''
  q = q.replace(/^[【\[][^】\]]{1,12}[】\]]\s*/, '')
  q = q.replace(/^(话术|原话|开场|通用句型|好友申请语|第一条消息|黄金话术)\s*[｜|：:]\s*/, '')
  q = q.replace(/^(王总|张总|李总|刘总|陈总|杨总|赵总|黄总|周总|吴总|徐总|孙总|马总|朱总|胡总|郭总|何总|高总|林总|罗总|郑总|梁总|谢总|宋总|唐总|许总|韩总|冯总|邓总|曹总|彭总|曾总|萧总|田总|董总|袁总|潘总|蒋总|蔡总|余总|杜总|叶总|程总|苏总|魏总|吕总|丁总|任总|沈总|姚总|卢总|姜总|崔总|钟总|谭总|陆总|汪总|范总|金总|石总|廖总|贾总|夏总|韦总|付总|方总|白总|邹总|孟总|熊总|秦总|邱总|江总|尹总|薛总|闫总|段总|雷总|侯总|龙总|史总|陶总|黎总|贺总|顾总|毛总|郝总|龚总|邵总|万总|钱总|严总|覃总|武总|戴总|莫总|孔总|向总|常总)[，,]?\s*/, who === '您' ? '您好，' : who + '，')
  return stripAiCliches(q)
}

// ---------------------------------------------------------------- 上下文判断
//   认卡点、认阶段、认金额：只做"从已有事实里挑"，不猜不存在的东西。
function extractActiveBlocker(logs) {
  const text = logs.map((l) => `${l.what || ''} ${l.react || ''}`).join(' ')
  if (/智算|算力|并发|额度|限流/.test(text)) return { key: 'zhisuan_compute', label: '卡在智算/算力' }
  if (/API|接口|渠道|代理|计费|配额/.test(text)) return { key: 'api_channel', label: '卡在API/代理计费' }
  if (/大纲|报告质量|依据不准|返工|打回|格式/.test(text)) return { key: 'quality_gap', label: '卡在报告质量' }
  if (/预算|审批|领导|汇报|立项|走流程/.test(text)) return { key: 'approval', label: '卡在预算审批' }
  if (/到期|续费|额度快|见底/.test(text)) return { key: 'renewal', label: '卡在到期续费' }
  return null
}

function extractQuoteOfferAmount(logs) {
  const text = logs.map((l) => `${l.what || ''} ${l.react || ''}`).join(' ')
  const m = text.match(/(?:报价|方案|一期|首期)[^。；;]{0,12}?([0-9]+(?:\.[0-9]+)?)\s*(万|元|W)/i)
  if (!m) return ''
  const num = Number(m[1])
  if (!isFinite(num) || num <= 0) return ''
  return m[2] === '元' ? `${num}元` : `${num}万`
}

export function analyzeContext({ profile = {}, sop = {}, prof = {}, lastLog = null, recentLogs = [], card = null } = {}) {
  const stage = String(sop.current || sop.stage || profile.stage || '').trim()
  const seq = Number(sop.seq || 0)
  const paid = Number(profile.paid || 0)
  const status = String(profile.status || '').trim()
  const touch = String(profile.touch || '').trim()
  const level = String(profile.level || '').trim()
  const bucket = String(profile.bucket || '').trim()

  let days = Number(profile.days || profile.silentDays || 0)
  if (!days && card && card.why) {
    const dm = String(card.why).match(/停了?\s*(\d+)\s*天/)
    if (dm) days = Number(dm[1])
  }

  const tailLogs = Array.isArray(recentLogs) && recentLogs.length ? recentLogs.slice(-12) : (lastLog ? [lastLog] : [])
  const allWhat = (Array.isArray(recentLogs) && recentLogs.length ? recentLogs : tailLogs)
    .map((l) => `${l.what || ''} ${l.react || ''}`).join(' ')

  const isChannelOrApi = /代理|渠道|API\s*KEY|嵌入|中转|代理商/.test(`${allWhat} ${profile.note || ''} ${prof.intro || ''}`)
  const blocker = extractActiveBlocker(tailLogs)

  const lastWhat = String(lastLog?.what || '')
  const lastReact = String(lastLog?.react || '')
  const onlyNoConnect = tailLogs.length > 0 && tailLogs.every((l) =>
    /无法接通|未接通|无人接听|未接|待通过|申请加微信|好友申请|暂无回复|未回/.test(`${l.what || ''} ${l.react || ''}`))
  const isWechatPending = /待微信通过|未触达/.test(touch) || /申请加微信|待通过/.test(`${lastWhat} ${lastReact}`)
  const neverConnected = isWechatPending && (onlyNoConnect || !safePublicFollowWhat(lastLog))

  const quoteAmount = extractQuoteOfferAmount(tailLogs)
  const isSignedOrPaid = seq === 7 || /成交签约/.test(stage) || paid >= 1000 || bucket === 'standard'
  const hasQuoted = !isSignedOrPaid && (
    Boolean(quoteAmount) || /方案报价|商务推进|私有化签约/.test(stage) || seq >= 11
  )
  const isPaidStandard = isSignedOrPaid || (paid > 0 && !hasQuoted && bucket !== 'custom')
  const isEnterpriseEarly = !isPaidStandard && !hasQuoted && (
    (seq >= 8 && seq <= 10) || /企业级机会|决策链摸排|需求与现状勘察/.test(stage) || (bucket === 'custom' && seq < 11)
  )

  const badgeParts = []
  if (level) badgeParts.push(`${level}级`)
  if (isChannelOrApi) badgeParts.push('API/代理客户')
  if (isPaidStandard) badgeParts.push(paid > 0 ? `已付费成交(¥${paid})` : '已成交老客')
  else if (bucket === 'custom') badgeParts.push('定制开发')
  if (stage) badgeParts.push(`阶段${seq ? seq + '·' : ''}${stage}`)
  if (days >= 7) badgeParts.push(`停滞${days}天`)
  if (quoteAmount) badgeParts.push(`已报${quoteAmount}`)
  if (blocker) badgeParts.push(blocker.label)
  if (status) badgeParts.push(status)
  if (isWechatPending) badgeParts.push('微信待通过')

  return {
    stage, seq, paid, status, touch, level, bucket, days, lastReact, allWhat,
    isChannelOrApi, blocker, neverConnected, isWechatPending, quoteAmount, hasQuoted,
    isPaidStandard, isEnterpriseEarly,
    contextBadge: badgeParts.join(' · ') || '常规跟进判断',
  }
}

// ---------------------------------------------------------------- 品牌口径（不写死公司名）
function brandCtx() {
  let prof = {}
  try { prof = (aiPolicy() || {}).profile || {} } catch (e) { prof = {} }
  const company = String(prof.company || '').trim()
  const product = String(prof.product || '').trim()
  const self = company || '我'
  return {
    company,
    product,
    intro: company ? `${company}这边` : '我这边',
    tool: product || '这套工具',
  }
}

// ---------------------------------------------------------------- 好友验证短语（≤38 字）
function buildVerifyLine(ctx, who) {
  if (!ctx.isWechatPending) return ''
  const hello = who === '您' ? '您好，' : `${who}，`
  const b = brandCtx()
  if (ctx.isPaidStandard) {
    return `${hello}${b.intro}，${b.tool}刚升级，加您发下新版实操。`.slice(0, 38)
  }
  return `${hello}${b.intro}，方便加个微信把同类实操案例发您看下。`.slice(0, 38)
}

// ---------------------------------------------------------------- 场景切口（10 类）
function pickDirectScenes(ctx, scene, prof = {}, growthArticles = []) {
  const whoWord = '{who}'
  const b = brandCtx()
  const reactLow = ctx.lastReact
  const topArt = Array.isArray(growthArticles) && growthArticles.length ? growthArticles[0] : null
  const artRef = topArt ? `刚发了篇《${String(topArt['选题'] || '')}》${topArt['链接'] ? `（${topArt['链接']}）` : ''}` : ''

  // 1. API/代理渠道
  if (ctx.isChannelOrApi) {
    if (ctx.blocker && ctx.blocker.key === 'zhisuan_compute') {
      return {
        styleLabel: 'API/代理老客 · 算力对齐切口',
        wechat: `${whoWord}，上次聊到上新系统主要卡在算力调度和对接这边，最近我们把 API 侧配额和计费方式理顺了一版。这周哪天约 10 分钟把接口方案跟您对齐下？`,
        voice: `${whoWord}，之前卡住的算力和 API 对接方式我们理出了新方案，您周几有空 10 分钟电话把成本和接口对一下？`,
      }
    }
    return {
      styleLabel: 'API/代理伙伴协同与上新沟通',
      wechat: `${whoWord}，近期新版能力和接口侧刚做完一波对接优化，对 API 接入方和渠道客户更稳了。您近期终端客户上新推进得怎么样，有需要技术配合拉通的地方吗？`,
      voice: `${whoWord}，跟您对下近期 API 运行和对接进度，最近客户端反馈主要卡在哪块？`,
    }
  }

  // 2. 报告质量/大纲卡点
  if (ctx.blocker && ctx.blocker.key === 'quality_gap') {
    return {
      styleLabel: '产品质量/大纲问题定点回访',
      wechat: `${whoWord}，之前您反馈大纲调整和依据准确度卡手，这波版本刚把「自定义大纲锁死」和政策依据溯源核验修完。发我一个您常做的项目题，我跑一版新版对比让您验验看？`,
      voice: `${whoWord}，之前您提的大纲和依据报错，新版已经针对性改完了。咱们不空讲，找您手头一份项目现场验一下？`,
    }
  }

  // 3. 已付费/已成交老客
  if (ctx.isPaidStandard) {
    if (ctx.blocker && ctx.blocker.key === 'renewal') {
      return {
        styleLabel: '老客到期/额度补充切口',
        wechat: `${whoWord}，看账号这期消耗跑得挺稳，额度快到续费/补充节点了。新版把测算直接进了报告，这次按您原频次配个包还是顺带把测算加上？`,
        voice: `${whoWord}，看您账号用得挺频，这期快到期/见底了，按您近几个月的报告量我帮您算一档最划算的续费方案？`,
      }
    }
    if (ctx.isWechatPending || ctx.status === '挂起冷备') {
      return {
        styleLabel: '已付费老客新版/能力唤醒',
        wechat: `${whoWord}，${b.intro}。这周刚把「测算一键入稿」和分类型模板升完版，比以前少改一半格式。最近手头有新报告要赶吗？${artRef ? `顺手发您看下：${artRef}` : `把新版操作重点发您看看。`}`,
        voice: `${whoWord}，${b.intro}回访下，最近把测算和可研报告打通了，您之前账号还能接着用，近期有新项目需要跑一版对比吗？`,
      }
    }
    return {
      styleLabel: '已成交老客使用推进与复购',
      wechat: `${whoWord}，账号这段时间跑报告顺手吗？新版本打通了测算直接入稿，${artRef || '省了不少表格来回倒腾的工时'}，您这周哪天方便花 5 分钟看下怎么在团队里扩用？`,
      voice: `${whoWord}，回访下账号近期用得怎么样，有没有模板或测算哪一步需要技术帮您调顺的？`,
    }
  }

  // 4. 已报价的高阶单
  if (ctx.hasQuoted) {
    const qNote = ctx.quoteAmount ? `（一期 ${ctx.quoteAmount}）` : ''
    return {
      styleLabel: '高阶已报价单破局（决策清障/拆小一期）',
      wechat: `${whoWord}，上次方案${qNote}过了一阵了，您直接跟我交个底：卡在预算审批额度，还是领导更倾向先挑 1 个核心部门按轻量化小范围试跑看数？如果要给一把手递一页投入产出对比，我先整理好发您？`,
      voice: `${whoWord}，咱们前面方案报价都聊透了，您跟我说句实在话：现在是预算口还没到时间，还是想先缩个一期轻量试跑拿数据去汇报？`,
    }
  }

  // 5. 未接通/未加通微信（严禁"上次聊到"）
  if (ctx.neverConnected) {
    return {
      styleLabel: '未接通后微信轻量破冰',
      wechat: `${whoWord}，您好，${b.intro}。刚刚电话没接通怕您正忙：新版已经把政府/企业模板分开，测算也能一键成表，${artRef || '您手头有急稿时喊我先跑份初稿对比参考。'}`,
      voice: `${whoWord}，您好，${b.intro}。看您之前注册过，平时写报告最耗时间的是找政策依据还是后面的测算？`,
    }
  }

  // 6. 价格异议
  if (/贵|价格|预算|比价|太高/.test(reactLow) || /价格异议/.test(scene)) {
    return {
      styleLabel: '按人天算账（拒绝直接降价）',
      wechat: `${whoWord}，价格得看划不划算：以前写份报告查资料加测算要两三天，用${b.tool}半天出初稿。团队一个月大概几份报告？我按用量给您配两档轻重对比看看。`,
      voice: `${whoWord}，价格咱们不虚算，就看每份省下几个人天。您团队现在一份报告通常几个人写、花几天？`,
    }
  }

  // 7. 企业级前期（阶段 8-10）
  if (ctx.isEnterpriseEarly) {
    return {
      styleLabel: '企业级前期（摸决策链 / 权属清单）',
      wechat: `${whoWord}，像咱们单位平时写报告，骨干一忙或交接，历史底稿经验很难留存。我理了一页《资料清单＋权限矩阵》（权属归贵单位、人工审校留痕），约您 15 分钟对下谁牵头、先拿哪类报告测一下？`,
      voice: `${whoWord}，企业级这边我们先不谈大方案，就先对两件事：谁来牵头、先拿哪类高频报告跑小试点拿数比对，周几方便 15 分钟过下清单？`,
    }
  }

  // 8. 沉默激活
  if (/不回|没回|挂起|激活|沉默/.test(`${scene}${reactLow}`)) {
    return {
      styleLabel: '轻触达项目节奏（附干货不硬催）',
      wechat: `${whoWord}，${artRef ? `${artRef}，里面有几个模板和核验口径跟你们业务很贴。` : '这周新版把分类型模板和测算入稿打通了。'}最近有赶着交的项目的话喊我，先带您跑一版初稿比对。`,
      voice: `${whoWord}，最近项目节奏怎么样？手头有急着交或刚立项的吗，有的话我先帮跑份初稿看质量？`,
    }
  }

  // 9. 首触
  if (/首触|首次|线索获取|激活指导/.test(`${ctx.stage}${scene}`)) {
    return {
      styleLabel: '首触实战（直击痛点+二选一）',
      wechat: `${whoWord}，您好，${b.intro}。看您前两天刚注册账号，写报告最费工的是前期找依据搭框架，还是财务测算？挑一份您在做的项目我 10 分钟带跑一版初稿，今天下午还是明天上午方便？`,
      voice: `${whoWord}，您好，${b.intro}。看您刚在平台注册，平时写报告最头疼找政策资料，还是测算表格老对不上？`,
    }
  }

  // 10. 常规推进
  return {
    styleLabel: '实操推进（带真项目看结果）',
    wechat: `${whoWord}，{whatLead}这周新版把测算和分类型模板打通了。拿您手头正在做的一份报告，我 10 分钟带跑一版初稿直接对比省多少时间，今天下午还是明天上午方便？`,
    voice: `${whoWord}，咱不背功能清单，直接挑您手头最急的那份项目，10 分钟带您跑出初稿看真实省工效果。`,
  }
}

// 校验：清洗 + 已付费老客不能出现"刚注册"这类错误话术
function validateHumanScript(text, ctx) {
  let out = stripAiCliches(text)
  if (INTERNAL_WHAT_RE.test(out)) out = out.replace(/上次聊到「[^」]*」[，,]?\s*/g, '')
  if (ctx.isPaidStandard) {
    out = out.replace(/看您前两天刚注册账号[，,]?/g, '看您近期账号在用着，')
    out = out.replace(/看您刚在平台注册[，,]?/g, '看您账号已经在用了，')
  }
  return out
}

// ---------------------------------------------------------------- 对外主入口
//   buildHumanBattleScript({profile,sop,prof,lastLog,recentLogs,card,ragHits,growthArticles,leadOrigin,styleIndex})
//   返回的 howFormatted 可直接贴进作战卡「怎么开口」；alternatives 是备选切口（可轮换）。
export function buildHumanBattleScript({
  profile = {}, sop = {}, prof = {}, lastLog = null, recentLogs = [], card = null,
  ragHits = [], growthArticles = [], leadOrigin = null, styleIndex = 0,
} = {}) {
  const ctx = analyzeContext({ profile, sop, prof, lastLog, recentLogs, card })
  const who = formatClientGreeting(profile, '您')
  const scene = String((card && card.scene) || '').trim()

  const publicWhat = ctx.neverConnected ? '' : safePublicFollowWhat(lastLog)
  const whatLead = publicWhat ? `上次聊到「${publicWhat}」，` : ''

  const baseTpl = pickDirectScenes(ctx, scene, prof, growthArticles)
  const primaryWechat = validateHumanScript(baseTpl.wechat.replace(/\{who\}/g, who).replace(/\{whatLead\}/g, whatLead), ctx)
  const primaryVoice = validateHumanScript(baseTpl.voice.replace(/\{who\}/g, who).replace(/\{whatLead\}/g, whatLead), ctx)
  const wechatVerify = buildVerifyLine(ctx, who)

  const basis = []
  const alternatives = [{
    label: baseTpl.styleLabel,
    wechat: primaryWechat,
    voice: primaryVoice,
    source: `精准上下文切口（${ctx.contextBadge}）`,
  }]

  for (const h of Array.isArray(ragHits) ? ragHits : []) {
    const quotes = Array.isArray(h['原话列表']) && h['原话列表'].length
      ? h['原话列表'] : (h['参考原话'] ? [h['参考原话']] : [])
    const cleanQ = quotes.map((q) => cleanQuoteText(q, who)).filter((q) => q.length >= 16)
    const snippetClean = stripAiCliches(String(h['片段'] || '').slice(0, 140))
    basis.push({
      title: h['标题'] || '', source: h['来源'] || '', isManual: !!h['isManual'],
      quote: cleanQ[0] || '', snippet: snippetClean,
    })
    if (cleanQ[0]) {
      const altW = validateHumanScript(cleanQ[0].length > 140 ? cleanQ[0].slice(0, 140) + '…' : cleanQ[0], ctx)
      alternatives.push({
        label: `手册原话 · ${String(h['标题'] || '').slice(0, 22)}`,
        wechat: altW, voice: primaryVoice,
        source: h['来源'] || h['标题'] || '本地营销资料库',
      })
    } else if (h['isManual'] && snippetClean.length >= 24) {
      alternatives.push({
        label: `实战要点 · ${String(h['标题'] || '').slice(0, 22)}`,
        wechat: validateHumanScript(`${who === '您' ? '您好，' : who + '，'}针对咱们现在卡点有个直接的做法：${snippetClean.slice(0, 88)}。这周约 10 分钟我给您顺一下怎么用？`, ctx),
        voice: primaryVoice,
        source: h['来源'] || h['标题'] || '本地营销资料库',
      })
    }
  }

  if (alternatives.length === 1) {
    const b = brandCtx()
    const minimal = ctx.isPaidStandard
      ? '这周刚把测算和模板连起来了，您手头要是有新项目我带过一遍新版入口？'
      : (ctx.hasQuoted
        ? '咱们前面报过一期方案，这周方便花 10 分钟过一版「先拆小试跑/一页汇报」的调整吗？'
        : `新版把分类型模板和测算打通了，挑份您手头在做的项目我 10 分钟带您跑份初稿？`)
    alternatives.push({
      label: '极简轻触达（≤45字）',
      wechat: validateHumanScript(`${who === '您' ? '您好，' : who + '，'}${minimal}`.slice(0, 45), ctx),
      voice: primaryVoice,
      source: `极简备选切口（${b.tool}）`,
    })
  }

  const idx = Math.abs(Number(styleIndex) || 0) % alternatives.length
  const picked = alternatives[idx]
  const topBasis = basis[0] || null
  const recentSummaryLines = (Array.isArray(recentLogs) ? recentLogs : []).slice(-5)
    .map((l) => `- [${l.date || '无期'}][${l.stage || '未标'}] ${String(l.what || '').slice(0, 70)}${l.react ? `（反馈：${l.react}）` : ''}`)

  const howFormatted = [
    `【依据】${ctx.contextBadge}`,
    wechatVerify ? `【加微信验证短语（≤38字）】\n${wechatVerify}` : '',
    `【微信一句话切口 · ${picked.label}】`,
    picked.wechat,
    '',
    '【电话开口（前2句）】',
    picked.voice,
    topBasis ? `\n【资料库实战依据】${topBasis.source || topBasis.title}${topBasis.quote ? `\n原话参考：「${topBasis.quote.slice(0, 120)}」` : ''}` : '',
  ].filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== '')).join('\n')

  return {
    styleIndex: idx,
    totalStyles: alternatives.length,
    styleLabel: picked.label,
    contextBadge: ctx.contextBadge,
    wechatVerify,
    source: picked.source,
    wechat: picked.wechat,
    voice: picked.voice,
    alternatives,
    basis,
    growthArticles,
    leadOrigin,
    recentSummaryLines,
    howFormatted,
  }
}
