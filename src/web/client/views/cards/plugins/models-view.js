// 模型管理（插件卡「模型」类的数据与详情渲染）
// 2026-12-09 自全局根 models 预览页整页迁入并改为原生：列表走宿主 MgrUI 壳（与插件/技能/应用同构），
// 供应商详情 / 模型详情 / 新增供应商弹窗在此渲染；不再使用 iframe。唯一的写盘对象 = 全局根密钥池
// `.claude/credentials.json`（label = 全局根 · 散装对话），与价目缓存、models.dev 元数据只读。
// 卡片公开 API（agent 经 CardCall 调用）由 cardBus 内联卡承载：state / AddNewAPIKey / SyncVision / refresh / openAdd。

import { MgrUI } from '../../../core/mgr-ui.js'
import { I } from '../../../core/icons.js'
import { esc, toast } from '../../../core/util.js'
import { apiUrl } from '../../../engine/gateway.js'
import { cardBus } from '../../../engine/card-bus.js'
/* @module views/cards/plugins/models-view.js */
  // IIFE 隔离内部标识符：拼接器把各件拼进同一作用域，本件与兄弟类存在大量同名工具函数。
  const modelsKind = (() => {

  const ROOT_LABEL = '全局根 · 散装对话'
  const CRED_PATH = '.claude/credentials.json'
  const PRICING_PATH = '.claude/cache/model-pricing.json'
  const MODELS_DEV_URL = 'https://models.dev/api.json'

  // ---------- 视图状态 ----------
  let CRED = null
  let CRED_MTIME = 0
  let VIEW = { mode: 'grid' } // grid | detail（供应商）| model（模型）
  let PVIEW = null             // 进入模型详情时暂存的供应商详情态
  let LOADING = false
  let LOAD_ERR = ''
  let LOAD_PROMISE = null
  let BODY = null              // 当前卡体（详情渲染落点）
  let RERENDER = null          // 宿主整卡重渲（返回列表用）
  let GRID_REFRESH = null      // 宿主网格局部重渲（列表数据变化用）

  let catalogSeq = 0
  let modelInfoSeq = 0

  let MODELS_DEV = null
  let MODELS_DEV_ERR = ''
  let MODELS_DEV_FAILED_AT = 0
  let modelsDevPromise = null
  let PRICING = null
  let PRICING_ERR = ''
  let pricingPromise = null
  const CATALOG_CACHE = new Map()    // provider → { models, url, ok, error, at }
  const CATALOG_INFLIGHT = new Map() // provider → Promise
  const META_CACHE = new Map()       // provider\0model → models.dev 模型对象

  const SYM = { CNY: '¥', USD: '$' }
  const MODAL_ZH = { text: '文本', image: '图像', video: '视频', audio: '音频', pdf: 'PDF' }
  const REASON_ZH = { minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }
  const CATALOG_PROVIDER_OF = {
    deepseek: 'deepseek', glm: 'zhipuai', kimi: 'moonshotai', gemini: 'google',
    openai: 'openai', anthropic: 'anthropic', qwen: 'alibaba', doubao: 'volcengine',
    mistral: 'mistral', openrouter: 'openrouter',
  }
  const OFFICIAL_PROVIDER_OF = { deepseek: 'deepseek', glm: 'zhipu' }
  // 供应商展示名 = 公司/品牌名（与 domain/models.ts、侧栏模型选择器同口径）
  const PROVIDER_LABELS = {
    deepseek: 'DeepSeek', anthropic: 'Anthropic', claude: 'Anthropic',
    openai: 'OpenAI', gpt: 'OpenAI', qwen: '阿里巴巴', dashscope: '阿里巴巴',
    gemini: 'Google', glm: '智谱 AI', kimi: 'Moonshot AI', moonshot: 'Moonshot AI',
    openrouter: 'OpenRouter', mistral: 'Mistral AI', doubao: '字节跳动',
  }
  function providerLabel(name) { return PROVIDER_LABELS[String(name || '').toLowerCase()] || name }

  /* ---------- 供应商品牌图标（Simple Icons，内联自包含） ---------- */
  const ICONS = {
    anthropic: 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z',
    openai: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z',
    gemini: 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81',
    deepseek: 'M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45',
    qwen: 'M23.919 14.545 20.817 9.17l1.47-2.544a.56.56 0 0 0 0-.566l-1.633-2.83a.57.57 0 0 0-.49-.283h-6.207L12.487.402a.57.57 0 0 0-.49-.284H8.732a.56.56 0 0 0-.49.284L5.139 5.775h-2.94a.56.56 0 0 0-.49.284L.077 8.887a.56.56 0 0 0 0 .567L3.18 14.83l-1.47 2.545a.56.56 0 0 0 0 .566l1.634 2.83a.57.57 0 0 0 .49.283h6.205l1.47 2.545a.57.57 0 0 0 .49.284h3.266a.57.57 0 0 0 .49-.284l3.104-5.375h2.94a.57.57 0 0 0 .49-.283l1.634-2.828a.55.55 0 0 0-.004-.568M8.733.686l1.634 2.828-1.634 2.828H21.8L20.164 9.17H7.425L5.63 6.06Zm1.306 19.801-6.205-.002 1.634-2.83h3.265L2.201 6.344h3.267q3.182 5.517 6.367 11.032zm10.124-5.66L18.53 12l-6.532 11.315-1.634-2.83c2.129-3.673 4.25-7.351 6.373-11.028h3.592l3.102 5.374z',
    kimi: 'M21.765.351C22.998.351 24 1.353 24 2.586S22.998 4.82 21.765 4.82h-1.974c-.15 0-.26-.12-.26-.26V2.586A2.237 2.237 0 0 1 21.765.35M9.41 13.388l8.447-8.377c.16-.16.07-.471-.14-.471h-4.55s-.1.02-.14.06l-9.099 9.029c-.14.14-.35.02-.35-.21V4.81c0-.15-.1-.27-.221-.27H.22c-.12 0-.22.12-.22.27v18.57c0 .15.1.27.22.27h3.137c.12 0 .22-.12.22-.27v-3.79c0-.08.03-.16.08-.21l2.826-2.796c.07-.07.16-.08.241-.03l7.546 5.551a8.9 8.9 0 0 0 4.018 1.493c.12.01.23-.11.23-.27V19.76c0-.14-.08-.25-.19-.26a5.8 5.8 0 0 1-2.355-.942l-6.533-4.73c-.14-.09-.15-.32-.03-.441',
    openrouter: 'M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z',
    glm: 'M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 001.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z',
    doubao: [
      'M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 002.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z',
      'M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 01-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 00-.216-1.084v-.002z',
      'M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z',
      'M17.305 4.961a199.47 199.47 0 01-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z',
    ],
    mistral: 'M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z',
  }
  const BRAND_COLORS = {
    anthropic: '#d97757', openai: '#10a37f', gemini: '#4285f4', deepseek: '#4d6bfe', qwen: '#615ced',
    glm: '#3859ff', kimi: '#111111', openrouter: '#6467f2', doubao: '#325ab4', mistral: '#ff7000', other: '#6b7280',
  }
  // 官方彩色应用图标（Simple Icons / SVG Logos / 品牌官网 favicon，落 src/web/public/model-icons）
  const BRAND_IMAGES = {
    deepseek: '/model-icons/deepseek.svg', gemini: '/model-icons/gemini.svg',
    qwen: '/model-icons/qwen.svg', glm: '/model-icons/glm.png', claude: '/model-icons/claude.svg',
    doubao: '/model-icons/doubao.png', openrouter: '/model-icons/openrouter.svg', mistral: '/model-icons/mistral.svg',
  }
  const BRAND_TESTS = [
    ['claude', /claude/i],
    ['anthropic', /anthropic/i],
    ['openai', /openai|chatgpt|(^|[^a-z])gpt/i],
    ['gemini', /gemini|google|generativelanguage/i],
    ['deepseek', /deepseek/i],
    ['qwen', /qwen|dashscope|aliyun|tongyi|通义/i],
    ['glm', /glm|bigmodel|zhipu|智谱/i],
    ['kimi', /moonshot|kimi/i],
    ['openrouter', /openrouter/i],
    ['doubao', /doubao|bytedance|volc/i],
    ['mistral', /mistral/i],
  ]
  const HOST_TESTS = [
    ['anthropic', /anthropic/],
    ['gemini', /googleapis|generativelanguage|google\./],
    ['deepseek', /deepseek/],
    ['qwen', /dashscope|aliyun|qwen/],
    ['glm', /bigmodel|zhipu/],
    ['kimi', /moonshot/],
    ['openrouter', /openrouter/],
    ['doubao', /volc|bytedance/],
    ['mistral', /mistral/],
    ['openai', /openai/],
  ]
  function brandOf(name, cfg) {
    const n = String(name || '').toLowerCase()
    for (const [b, re] of BRAND_TESTS) if (re.test(n)) return b
    const models = (cfg && Array.isArray(cfg.models) ? cfg.models.join(' ') : '').toLowerCase()
    for (const [b, re] of BRAND_TESTS) if (re.test(models)) return b
    const host = String((cfg && cfg.baseUrl) || '').toLowerCase()
    for (const [b, re] of HOST_TESTS) if (re.test(host)) return b
    return 'other'
  }
  const isDark = () => document.documentElement.dataset.theme === 'dark'
  function iconImg(src, size) {
    return '<img class="brand-ic" src="' + src + '" alt="" style="width:100%;height:100%;object-fit:contain;border-radius:inherit;display:block">'
  }
  function brandSvg(brand, big) {
    const size = '100%'
    if (brand === 'openai') return iconImg(isDark() ? '/model-icons/openai-white.svg' : '/model-icons/openai.svg', size)
    if (brand === 'kimi') return iconImg(isDark() ? '/model-icons/kimi-white.svg' : '/model-icons/kimi.svg', size)
    const src = BRAND_IMAGES[brand]
    if (src) return iconImg(src, size)
    const d = ICONS[brand]
    const paths = Array.isArray(d) ? d : d ? [d] : []
    if (!paths.length) return ''
    const color = brand === 'anthropic' ? (isDark() ? '#e8eaed' : '#181818') : (BRAND_COLORS[brand] || BRAND_COLORS.other)
    const vb = brand === 'anthropic' ? '0 3.541 24 16.918' : '0 0 24 24'
    return '<svg viewBox="' + vb + '" aria-hidden="true" fill="currentColor" style="width:100%;height:100%;color:' + color + '">' +
      paths.map((p) => '<path d="' + p + '"/>').join('') + '</svg>'
  }

  /* ---------- 数据 ---------- */
  function providers() { return CRED && CRED.providers ? CRED.providers : {} }
  function api(p) { return apiUrl(p) }
  function scrollCardTop() {
    const sc = BODY && BODY.closest('.view-scroll')
    if (sc) sc.scrollTo({ top: 0 })
  }
  function renderGridHost() { if (GRID_REFRESH) GRID_REFRESH() }

  function loadModelsDev() {
    if (MODELS_DEV) return Promise.resolve(MODELS_DEV)
    if (Date.now() - MODELS_DEV_FAILED_AT < 60_000) return Promise.reject(new Error(MODELS_DEV_ERR || '元数据源暂不可用'))
    if (!modelsDevPromise) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 20_000)
      modelsDevPromise = fetch(MODELS_DEV_URL, { signal: ctl.signal })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
        .finally(() => clearTimeout(timer))
        .then((d) => { MODELS_DEV = d; MODELS_DEV_ERR = ''; return d })
        .catch((e) => {
          MODELS_DEV_ERR = e.message || String(e)
          MODELS_DEV_FAILED_AT = Date.now()
          modelsDevPromise = null
          throw e
        })
    }
    return modelsDevPromise
  }
  function loadPricing() {
    if (PRICING) return Promise.resolve(PRICING)
    pricingPromise ||= fetch(api('/gateway/file?label=' + encodeURIComponent(ROOT_LABEL) + '&path=' + encodeURIComponent(PRICING_PATH)))
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
      .then((txt) => { PRICING = JSON.parse(txt); PRICING_ERR = ''; return PRICING })
      .catch((e) => {
        PRICING_ERR = e.message || String(e)
        pricingPromise = null
        throw e
      })
    return pricingPromise
  }
  function prefetchModelInfo() {
    const jobs = []
    if (!MODELS_DEV && Date.now() - MODELS_DEV_FAILED_AT >= 60_000) jobs.push(loadModelsDev().catch(() => {}))
    if (!PRICING) jobs.push(loadPricing().catch(() => {}))
    if (!jobs.length) return
    Promise.all(jobs).then(() => {
      if (VIEW.mode === 'model') renderModelDetail()
      else if (VIEW.mode === 'detail') renderModelGrid(modelSection())
    })
  }

  function fetchCatalogData(name) {
    const running = CATALOG_INFLIGHT.get(name)
    if (running) return running
    const p = (async () => {
      const r = await fetch(api('/gateway/models/catalog?provider=' + encodeURIComponent(name)))
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status))
      return {
        models: Array.isArray(d.models) ? d.models : [],
        url: d.url || '',
        ok: d.ok !== false,
        error: d.ok === false ? (d.error || '供应商未返回模型清单') : '',
      }
    })().finally(() => CATALOG_INFLIGHT.delete(name))
    CATALOG_INFLIGHT.set(name, p)
    return p
  }
  function applyCatalogToView(name, data) {
    const st = providerStateFor(name)
    if (!st) return
    st.catalog = { models: mergeCatalog(data.models || [], st.selected), url: data.url || '' }
    st.error = data.ok ? '' : friendlyError(data.error || '供应商未返回模型清单')
    st.loading = false
    if (VIEW.mode === 'detail') { st.restoreScroll = currentScroll(); renderProviderDetail() }
    else renderModelDetail()
  }
  function prefetchCatalogs(force) {
    for (const name of Object.keys(providers())) {
      const cached = CATALOG_CACHE.get(name)
      if (!force && cached && cached.ok) continue
      fetchCatalogData(name)
        .then((d) => {
          const rec = { ...d, at: Date.now() }
          CATALOG_CACHE.set(name, rec)
          applyCatalogToView(name, rec)
        })
        .catch((e) => {
          const rec = { models: [], url: '', ok: false, error: friendlyError(e.message || e), at: Date.now() }
          CATALOG_CACHE.set(name, rec)
          applyCatalogToView(name, rec)
        })
    }
  }

  async function readCredentials() {
    const r = await fetch(api('/gateway/file?label=' + encodeURIComponent(ROOT_LABEL) + '&path=' + encodeURIComponent(CRED_PATH)))
    if (!r.ok) throw new Error('读取凭据池失败：HTTP ' + r.status)
    const m = /"?([\d.]+)"?/.exec(r.headers.get('ETag') || '')
    CRED_MTIME = m ? Number(m[1]) : 0
    CRED = JSON.parse(await r.text())
  }
  // 首次进入拉取；force = 手动刷新。结果回到网格（宿主局部重渲）。
  function ensureModels(force) {
    if (LOADING) return LOAD_PROMISE || Promise.resolve()
    if (CRED && !force) return Promise.resolve()
    LOADING = true
    LOAD_ERR = ''
    renderGridHost()
    LOAD_PROMISE = (async () => {
      try {
        await readCredentials()
        prefetchModelInfo()
        prefetchCatalogs(!!force)

        VIEW = { mode: 'grid' }
        PVIEW = null
      } catch (e) {
        LOAD_ERR = '加载失败：' + (e && e.message ? e.message : String(e))
      } finally {
        LOADING = false
        LOAD_PROMISE = null
        renderGridHost()
      }
    })()
    return LOAD_PROMISE
  }
  function modelsState() { return { loading: LOADING, error: LOAD_ERR } }

  /* ---------- 供应商列表（宿主网格） ---------- */
  function providerItem(name, cfg) {
    const active = CRED.activeProvider === name
    const count = Array.isArray(cfg.models) ? cfg.models.length : 0
    return {
      key: name,
      name: providerLabel(name),
      desc: [count + ' 个已启用模型', cfg.baseUrl].filter(Boolean).join(' · '),
      icon: brandSvg(brandOf(name, cfg)),
      color: MgrUI.color(name),
      initial: (name[0] || '?').toUpperCase(),
      action: active ? { on: true, title: '默认供应商' } : undefined,
    }
  }
  function modelsItems(q) {
    const query = String(q || '').trim().toLowerCase()
    const ps = providers()
    return Object.keys(ps)
      .filter((n) => !query || n.toLowerCase().includes(query) || providerLabel(n).toLowerCase().includes(query) || String(ps[n].baseUrl || '').toLowerCase().includes(query))
      .map((n) => providerItem(n, ps[n]))
  }

  /* ---------- 供应商详情 ---------- */
  function currentScroll() {
    const sc = BODY && BODY.closest('.view-scroll')
    return sc ? sc.scrollTop : 0
  }
  function restoreScroll(top) {
    const sc = BODY && BODY.closest('.view-scroll')
    if (sc && top) sc.scrollTop = top
  }
  function modelSection() {
    return BODY ? BODY.querySelector('.model-sec') : null
  }
  function renderProviderDetail() {
    const name = VIEW.provider
    const cfg = providers()[name]
    if (!cfg || !BODY) { backToGrid(); return }
    const active = CRED.activeProvider === name
    MgrUI.detail(BODY, {
      typeLabel: '供应商',
      name: providerLabel(name),
      icon: brandSvg(brandOf(name, cfg), true),
      color: MgrUI.color(name),
      initial: (name[0] || '?').toUpperCase(),
      action: active ? { on: true, title: '默认供应商' } : undefined,
      onBack() { backToGrid() },
      onMounted(host) {
        const d = host.querySelector('.mgr-dl-desc')
        if (d) d.remove()
        const sec = host.querySelector('.mgr-dl-sec')
        if (sec) sec.remove()
        mountModelSection(host)
      },
    })
    if (VIEW.restoreScroll) { restoreScroll(VIEW.restoreScroll); VIEW.restoreScroll = 0 }
  }
  function mountModelSection(host) {
    const pane = host.querySelector('.mgr-detail')
    if (!pane) return
    pane.classList.add('models-view')
    const sec = document.createElement('div')
    sec.className = 'model-sec'
    sec.innerHTML =
      '<div class="model-bar">' +
        '<div class="mgr-search">' + I.mag + '<input type="text" data-model-search placeholder="搜索模型…" autocomplete="off" spellcheck="false"></div>' +
        '<span class="mgr-note" data-cat-note hidden></span>' +
        '<button class="mgr-retry" type="button" data-act="save">保存启用项</button>' +
      '</div>' +
      '<div class="mgr-grid" data-mgr-grid></div>'
    pane.appendChild(sec)
    sec.querySelector('[data-model-search]').value = VIEW.q || ''
    syncNote()
    syncSelection()
    renderModelGrid(sec)
  }
  function modelGridOpts() {
    const q = String(VIEW.q || '').trim().toLowerCase()
    const rows = (VIEW.catalog.models || []).filter((m) => !q || m.id.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
    const dates = new Map(rows.map((m) => [m.id, (metaFor(VIEW.provider, m.id) || {}).release_date || '']))
    rows.sort((a, b) => {
      const da = dates.get(a.id)
      const db = dates.get(b.id)
      if (da && db) return db < da ? -1 : db > da ? 1 : 0
      if (da) return -1
      if (db) return 1
      return 0
    })
    return {
      items: rows.map(modelItem),
      empty: q ? '没有匹配的模型' : '暂无模型',
      onItem(key) { openModelDetail(key) },
      onAction(key) { toggleModel(key) },
    }
  }
  function renderModelGrid(host) { MgrUI.grid(host || modelSection() || BODY, modelGridOpts()) }
  function modelItem(m) {
    const on = VIEW.selected.has(m.id)
    const tags = []
    if (m.vision) tags.push('识图')
    if (m.tool) tags.push('工具绑定')
    if (on) tags.push('已启用')
    return {
      key: m.id,
      name: m.id,
      desc: [m.name, ...tags].filter(Boolean).join(' · '),
      color: MgrUI.color(m.id),
      initial: (m.id[0] || '?').toUpperCase(),
      action: { on, key: m.id, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
    }
  }

  /* ---------- 模型详情 ---------- */
  function findMeta(models, lower) {
    if (!models) return null
    for (const [k, m] of Object.entries(models)) {
      if (k.toLowerCase() === lower) return m
      const canon = m && m.canonical_model_id
      if (canon && String(canon).toLowerCase().split('/').pop() === lower) return m
      if (m && String(m.id || '').toLowerCase().split('/').pop() === lower) return m
    }
    return null
  }
  function metaFor(provider, model) {
    const lower = String(model).toLowerCase()
    const key = provider + '\u0000' + lower
    if (META_CACHE.has(key)) return META_CACHE.get(key)
    if (!MODELS_DEV) return null
    const pid = CATALOG_PROVIDER_OF[provider] || provider
    let result = null
    const local = findMeta(MODELS_DEV[pid] && MODELS_DEV[pid].models, lower)
    if (local) result = { ...local, __from: pid }
    else {
      for (const [p, node] of Object.entries(MODELS_DEV)) {
        if (p === pid) continue
        const hit = findMeta(node && node.models, lower)
        if (hit) { result = { ...hit, __from: p }; break }
      }
    }
    META_CACHE.set(key, result)
    return result
  }
  function visionFromMeta(provider, model) {
    const meta = metaFor(provider, model)
    if (!meta || !meta.modalities || !Array.isArray(meta.modalities.input)) return undefined
    return meta.modalities.input.includes('image')
  }
  function applyVisionFromMeta(cfg, provider, models) {
    if (!cfg || !Array.isArray(models) || !models.length) return 0
    let changed = 0
    cfg.modelVision = cfg.modelVision && typeof cfg.modelVision === 'object' ? cfg.modelVision : {}
    for (const id of models) {
      const v = visionFromMeta(provider, id)
      if (v === true) { if (cfg.modelVision[id] !== true) { cfg.modelVision[id] = true; changed++ } }
      else if (v === false && Object.prototype.hasOwnProperty.call(cfg.modelVision, id)) { delete cfg.modelVision[id]; changed++ }
    }
    return changed
  }
  async function ensureModelMeta() {
    if (!MODELS_DEV) await loadModelsDev().catch(() => {})
    return !!MODELS_DEV
  }

  function priceFor(provider, model, meta) {
    const name = String(model).toLowerCase()
    const offId = OFFICIAL_PROVIDER_OF[provider]
    const off = offId && PRICING && PRICING.official && PRICING.official[offId]
    const offEntry = off && off.models && off.models[name]
    if (offEntry && Array.isArray(offEntry.tiers) && offEntry.tiers.length) {
      return { source: offEntry.source || off.source, tiers: offEntry.tiers, currency: offEntry.tiers[0].currency || 'CNY' }
    }
    const catId = CATALOG_PROVIDER_OF[provider]
    const cat = catId && PRICING && PRICING.catalog && PRICING.catalog[catId]
    const catEntry = cat && cat.models && cat.models[name]
    if (catEntry && Array.isArray(catEntry.tiers) && catEntry.tiers.length) {
      return { source: catEntry.source || cat.source, tiers: catEntry.tiers, currency: catEntry.tiers[0].currency || 'USD' }
    }
    const cost = meta && meta.cost
    if (cost && (typeof cost.input === 'number' || typeof cost.output === 'number')) {
      return {
        source: 'models.dev/' + (meta.__from || catId || provider),
        currency: 'USD',
        tiers: [{
          money: {
            input: cost.input || 0,
            output: cost.output || 0,
            cacheRead: cost.cache_read || 0,
            cacheWrite: typeof cost.cache_write === 'number' ? cost.cache_write : (cost.input || 0),
          },
          currency: 'USD',
        }],
      }
    }
    return null
  }
  function currentPeriod() {
    const bj = new Date(Date.now() + 8 * 3600_000)
    const day = bj.getUTCDay()
    if (day === 0 || day === 6) return 'offPeak'
    const h = bj.getUTCHours()
    return (h >= 9 && h < 12) || (h >= 14 && h < 18) ? 'peak' : 'offPeak'
  }
  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—'
    return String(Math.round(n * 10000) / 10000)
  }
  function fmtTokens(n) {
    const v = Number(n)
    if (!isFinite(v) || v <= 0) return '—'
    const s = v.toLocaleString('zh-CN')
    return v >= 1_000_000 ? s + '（约 ' + (Math.round(v / 100_000) / 10) + 'M）' : s
  }
  function bandLabel(t) {
    const b = []
    if (t.inputMinK != null || t.inputMaxK != null) {
      b.push('输入 ' + (t.inputMinK != null ? t.inputMinK : 0) + 'K–' + (t.inputMaxK != null ? t.inputMaxK + 'K' : '不限'))
    }
    if (t.outputMinK != null || t.outputMaxK != null) {
      b.push('输出 ' + (t.outputMinK != null ? t.outputMinK : 0) + 'K–' + (t.outputMaxK != null ? t.outputMaxK + 'K' : '不限'))
    }
    return b.join(' · ')
  }
  function priceCardsHtml(tier) {
    const sym = SYM[tier.currency] || ''
    const rate = PRICING && typeof PRICING.rate === 'number' ? PRICING.rate : null
    const cells = [['输入', tier.money.input], ['输出', tier.money.output], ['缓存读', tier.money.cacheRead], ['缓存写', tier.money.cacheWrite]]
    return '<div class="price-grid">' + cells.map(([k, v]) =>
      '<div class="price-card"><div class="price-k">' + esc(k) + '</div>' +
      '<div class="price-v">' + esc(sym + fmtNum(v)) + '<span class="price-u">/ 百万 tokens</span></div>' +
      (tier.currency === 'USD' && rate && typeof v === 'number'
        ? '<span class="price-alt">≈ ¥' + esc(fmtNum(v * rate)) + '</span>' : '') +
      '</div>').join('') + '</div>'
  }
  function priceSectionHtml(provider, model, meta, loading) {
    const price = priceFor(provider, model, meta)
    let body = ''
    if (!price) {
      let msg
      if (loading) msg = '正在加载价目…'
      else {
        const out = (meta && meta.modalities && meta.modalities.output) || []
        if (out.some((m) => m === 'image' || m === 'video' || m === 'audio')) {
          msg = '该模型按生成内容计费（图片/视频/音频），不是 token 单价；models.dev 与厂商价目均未收录金额。'
        } else if (PRICING_ERR) {
          msg = '价目缓存不可读（' + esc(PRICING_ERR) + '），models.dev 也未收录该模型单价。'
        } else {
          msg = '厂商价目与 models.dev 目录均未收录该模型单价。'
        }
      }
      body = '<div class="minfo-note' + (loading ? '' : ' warn') + '">' + msg + '</div>'
    } else {
      const multi = price.tiers.length > 1
      const cur = currentPeriod()
      body = price.tiers.map((t) => {
        const label = t.period ? (t.period === 'peak' ? '高峰时段' : '空闲时段') : bandLabel(t)
        const now = t.period && t.period === cur ? '<span class="price-now">当前时段</span>' : ''
        return (multi && label ? '<div class="price-tier"><div class="price-tier-h">' + esc(label) + now + '</div>' : '') +
          priceCardsHtml(t) + (multi && label ? '</div>' : '')
      }).join('')
      let note = price.currency === 'CNY' ? '人民币 / 百万 tokens' : ''
      if (price.tiers.some((t) => t.period)) note += (note ? '；' : '') + '高峰 = 工作日 9:00–12:00、14:00–18:00（北京时间）'
      if (note) body += '<div class="price-note">' + note + '</div>'
    }
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">API 价格<span class="minfo-src">每百万 tokens</span></h3>' + body + '</section>'
  }
  function capsOf(meta, catalogModel) {
    const caps = []
    if (meta) {
      const inp = (meta.modalities && meta.modalities.input) || []
      const out = (meta.modalities && meta.modalities.output) || []
      const outZh = { text: '文本生成', image: '图片生成', video: '视频生成', audio: '音频生成' }
      out.forEach((m) => { if (outZh[m]) caps.push(outZh[m]) })
      if (inp.includes('image')) caps.push('识图')
      if (inp.includes('video')) caps.push('视频理解')
      if (inp.includes('audio')) caps.push('音频输入')
      if (inp.includes('pdf')) caps.push('PDF 输入')
      if (meta.tool_call) caps.push('工具调用')
      if (meta.reasoning) caps.push('推理')
      if (meta.structured_output) caps.push('结构化输出')
      if (meta.attachment) caps.push('附件')
      if (meta.open_weights) caps.push('开源权重')
    } else {
      if (catalogModel && catalogModel.vision) caps.push('识图')
      if (catalogModel && catalogModel.tool) caps.push('工具调用')
    }
    return [...new Set(caps)]
  }
  function capsSectionHtml(meta, catalogModel, loading) {
    const caps = capsOf(meta, catalogModel)
    let src = ''
    if (meta && meta.modalities) {
      const inp = (meta.modalities.input || []).map((m) => MODAL_ZH[m] || m).join(' / ')
      const out = (meta.modalities.output || []).map((m) => MODAL_ZH[m] || m).join(' / ')
      src = '输入 ' + (inp || '—') + ' · 输出 ' + (out || '—')
    }
    let body
    if (caps.length) {
      body = '<div class="chips">' + caps.map((c, i) =>
        '<span class="chip' + (i < 3 ? ' strong' : '') + '">' + esc(c) + '</span>').join('') + '</div>'
    } else if (loading) {
      body = '<div class="minfo-note">正在加载模型能力…</div>'
    } else {
      body = '<div class="minfo-note">能力明细不可用（元数据源未收录该模型）。</div>'
    }
    const warn = !meta && MODELS_DEV_FAILED_AT
      ? '<div class="minfo-note warn">元数据源不可达（' + esc(MODELS_DEV_ERR) + '），仅显示本地清单已知能力。</div>'
      : ''
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">能力<span class="minfo-src">' + esc(src) + '</span></h3>' + body + warn + '</section>'
  }
  function reasoningLevels(meta) {
    if (!meta) return ''
    const opts = meta.reasoning_options
    if (!Array.isArray(opts) || !opts.length) return meta.reasoning ? '支持思考（档位未公开）' : ''
    const parts = []
    for (const o of opts) {
      if (!o || typeof o !== 'object') continue
      if (o.type === 'toggle') parts.push('可开关')
      else if (o.type === 'effort' && Array.isArray(o.values) && o.values.length) {
        parts.push(o.values.map((v) => REASON_ZH[v] || v).join(' / '))
      } else if (o.type === 'budget' || o.type === 'tokens') parts.push('按 token 预算')
    }
    return parts.join(' · ')
  }
  function infoSectionHtml(meta, provider, model) {
    const rows = [
      ['发布时间', meta && meta.release_date ? meta.release_date : '—'],
      ['更新时间', meta && meta.last_updated ? meta.last_updated : '—'],
    ]
    if (meta && meta.knowledge) rows.push(['知识截止', meta.knowledge])
    if (meta && meta.limit && meta.limit.context) rows.push(['上下文窗口', fmtTokens(meta.limit.context)])
    if (meta && meta.limit && meta.limit.output) rows.push(['最大输出', fmtTokens(meta.limit.output)])
    const levels = reasoningLevels(meta)
    if (levels) rows.push(['思考等级', levels])
    if (meta && meta.family) rows.push(['模型家族', meta.family])
    rows.push(['供应商', provider])
    rows.push(['模型 ID', model])
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">基本信息</h3><dl class="mgr-dl-kv">' +
      rows.map(([k, v]) => '<div class="mgr-dl-kvrow"><dt>' + esc(k) + '</dt><dd>' + esc(String(v)) + '</dd></div>').join('') +
      '</dl></section>'
  }

  function renderModelDetail() {
    const v = VIEW
    const cfg = providers()[v.provider]
    if (!cfg || !PVIEW || !BODY) { VIEW = { mode: 'grid' }; renderGridHost(); return }
    const meta = metaFor(v.provider, v.model)
    const catalogModel = ((PVIEW.catalog && PVIEW.catalog.models) || []).find((m) => m.id === v.model)
    const on = PVIEW.selected.has(v.model)
    const loading = !MODELS_DEV && !MODELS_DEV_FAILED_AT
    const desc = (meta && meta.description) || ''
    const sub = [meta && meta.name, meta && meta.family].filter(Boolean).join(' · ') ||
      (catalogModel && catalogModel.name) || v.provider
    MgrUI.detail(BODY, {
      typeLabel: providerLabel(v.provider),
      name: v.model,
      sub,
      icon: brandSvg(brandOf(v.provider, cfg), true),
      color: MgrUI.color(v.provider),
      initial: (v.provider[0] || '?').toUpperCase(),
      action: { on, key: v.model, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
      desc,
      onBack() { backToProvider() },
      onAction(key) { toggleModel(key) },
      onMounted(host) {
        const def = host.querySelector('.mgr-dl-sec')
        if (def) def.remove()
        if (!desc) { const d = host.querySelector('.mgr-dl-desc'); if (d) d.remove() }
        const pane = host.querySelector('.mgr-detail')
        if (!pane) return
        pane.classList.add('models-view')
        const wrap = document.createElement('div')
        wrap.innerHTML =
          priceSectionHtml(v.provider, v.model, meta, loading) +
          capsSectionHtml(meta, catalogModel, loading) +
          infoSectionHtml(meta, v.provider, v.model)
        pane.appendChild(wrap)
      },
    })
    scrollCardTop()
  }
  function openModelDetail(id) {
    if (VIEW.mode !== 'model') PVIEW = VIEW
    VIEW = { mode: 'model', provider: PVIEW.provider, model: id }
    renderModelDetail()
    loadModelInfo()
  }
  async function loadModelInfo() {
    const seq = ++modelInfoSeq
    const v = VIEW
    const needMeta = !MODELS_DEV && Date.now() - MODELS_DEV_FAILED_AT >= 60_000
    const needPrice = !PRICING
    if (!needMeta && !needPrice) return
    const jobs = []
    if (needMeta) jobs.push(loadModelsDev().catch(() => {}))
    if (needPrice) jobs.push(loadPricing().catch(() => {}))
    await Promise.all(jobs)
    if (seq !== modelInfoSeq || VIEW.mode !== 'model') return
    if (VIEW.provider !== v.provider || VIEW.model !== v.model) return
    renderModelDetail()
  }
  function backToProvider() {
    modelInfoSeq++
    if (!PVIEW) { backToGrid(); return }
    VIEW = PVIEW
    PVIEW = null
    renderProviderDetail()
    scrollCardTop()
  }

  function syncSelection() {
    const save = BODY && BODY.querySelector('[data-act="save"]')
    if (save) save.textContent = '保存启用项（' + VIEW.selected.size + '）'
  }
  function syncNote() {
    const input = BODY && BODY.querySelector('[data-model-search]')
    if (input) input.placeholder = VIEW.loading ? '正在拉取清单…' : '搜索模型…'
    const el = BODY && BODY.querySelector('[data-cat-note]')
    if (!el) return
    if (VIEW.error) {
      el.hidden = false
      el.className = 'mgr-note warn'
      el.textContent = VIEW.error + '，已列出密钥池现有模型。'
      el.title = el.textContent
    } else {
      el.hidden = true
      el.textContent = ''
      el.className = 'mgr-note'
    }
  }
  function toggleModel(id) {
    const sel = VIEW.mode === 'model' ? (PVIEW && PVIEW.selected) : VIEW.selected
    if (!sel) return
    if (sel.has(id)) sel.delete(id); else sel.add(id)
    if (VIEW.mode === 'model') { renderModelDetail(); return }
    renderModelGrid(modelSection())
    syncSelection()
  }

  function friendlyError(msg) {
    const s = String(msg || '')
    if (/certificate|cert\b|tls|ssl|handshake|schannel/i.test(s)) return 'TLS 握手失败，当前代理节点无法连接该端点'
    if (/abort|timeout|fetch failed|connect/i.test(s)) return '供应商端点不可达或超时'
    return s || '未知错误'
  }
  function providerStateFor(name) {
    if (VIEW.mode === 'detail' && VIEW.provider === name) return VIEW
    if (VIEW.mode === 'model' && PVIEW && PVIEW.provider === name) return PVIEW
    return null
  }
  async function loadCatalog(name) {
    const seq = ++catalogSeq
    const start = providerStateFor(name)
    if (start) { start.loading = true; start.error = ''; syncNote() }
    try {
      const d = await fetchCatalogData(name)
      CATALOG_CACHE.set(name, { ...d, at: Date.now() })
      const st = providerStateFor(name)
      if (seq !== catalogSeq || !st) return
      st.catalog = { models: d.models, url: d.url }
      st.error = d.ok ? '' : friendlyError(d.error || '供应商未返回模型清单')
    } catch (e) {
      const st = providerStateFor(name)
      if (seq !== catalogSeq || !st) return
      st.error = friendlyError(e.message || e)
      st.catalog = { models: Array.from(st.selected).map((id) => ({ id, enabled: true })), url: '' }
    } finally {
      const st = providerStateFor(name)
      if (seq === catalogSeq && st) {
        st.loading = false
        st.catalog.models = mergeCatalog(st.catalog.models, st.selected)
        st.restoreScroll = currentScroll()
        if (VIEW.mode === 'detail') renderProviderDetail()
        else renderModelDetail()
      }
    }
  }
  function mergeCatalog(list, selected) {
    const out = []
    const seen = new Set()
    for (const m of list) { if (!m || !m.id || seen.has(m.id)) continue; seen.add(m.id); out.push(m) }
    for (const id of selected) if (!seen.has(id)) { seen.add(id); out.push({ id, enabled: true }) }
    return out
  }

  /* ---------- 进入 / 返回 ---------- */
  function openProvider(name) {
    const cfg = providers()[name]
    if (!cfg) return
    const enabled = Array.isArray(cfg.models) ? cfg.models.map(String) : []
    const selected = new Set(enabled)
    PVIEW = null
    const cached = CATALOG_CACHE.get(name)
    const base = cached && cached.models.length
      ? cached.models
      : enabled.map((id) => ({ id, enabled: true, vision: !!(cfg.modelVision && cfg.modelVision[id] === true) }))
    VIEW = {
      mode: 'detail', provider: name, loading: !cached, error: cached ? cached.error : '', q: '',
      selected,
      catalog: { models: mergeCatalog(base, selected), url: cached ? cached.url : '' },
    }
    if (!cached) loadCatalog(name)
  }
  function backToGrid() {
    catalogSeq++
    modelInfoSeq++
    PVIEW = null
    VIEW = { mode: 'grid' }
    if (RERENDER) RERENDER()
  }

  async function saveProvider() {
    const name = VIEW.provider
    const enabled = (VIEW.catalog.models || []).map((m) => m.id).filter((id) => VIEW.selected.has(id))
    for (const id of VIEW.selected) if (!enabled.includes(id)) enabled.push(id)
    if (!enabled.length) { toast('至少启用一个模型'); return }
    const next = JSON.parse(JSON.stringify(CRED))
    const cfg = next.providers[name]
    cfg.models = enabled
    if (!cfg.activeModel || !enabled.includes(cfg.activeModel)) cfg.activeModel = enabled[0]
    await ensureModelMeta()
    applyVisionFromMeta(cfg, name, enabled)
    const btn = BODY && BODY.querySelector('[data-act="save"]')
    if (btn) { btn.disabled = true; btn.textContent = '保存中…' }
    try {
      const wr = await fetch(api('/gateway/file/write'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
      })
      const d = await wr.json().catch(() => ({}))
      if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请刷新后重试' : (d.error || ('HTTP ' + wr.status)))
      await readCredentials()
      await loadCatalog(name)
      toast('已保存 · ' + name + ' 启用 ' + enabled.length + ' 个模型')
    } catch (e) {
      toast('保存失败：' + (e.message || e))
      if (btn) { btn.disabled = false; btn.textContent = '保存启用项（' + VIEW.selected.size + '）' }
    }
  }

  // 事件委托：卡体内常驻
  function bindDelegates() {
    // 由宿主 mount 时调用一次；BODY 重挂后事件仍绑定在卡体（innerHTML 重写不换元素）
    if (!BODY || BODY.__modelsBound) return
    BODY.__modelsBound = true
    BODY.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')
      if (!act) return
      const a = act.dataset.act
      if (a === 'refresh') { ensureModels(true); return }
      if (a === 'addprov') { openAdd(); return }
      if (VIEW.mode !== 'detail') return
      if (a === 'save') { saveProvider(); return }
    })
    BODY.addEventListener('input', (e) => {
      if (!e.target.matches('[data-model-search]')) return
      VIEW.q = e.target.value
      renderModelGrid(modelSection())
    })
  }

  /* ---------- 新增供应商弹窗 ---------- */
  let MODAL = null
  function ensureModal() {
    if (MODAL) return MODAL
    MODAL = document.createElement('div')
    MODAL.className = 'mv-mask'
    MODAL.innerHTML =
      '<div class="mv-modal" role="dialog" aria-modal="true" aria-labelledby="mv-title">' +
        '<h2 id="mv-title">新增供应商</h2>' +
        '<div class="mv-field"><label for="mv-name">名称（providers 键名）</label><input id="mv-name" placeholder="例如 openrouter" autocomplete="off" spellcheck="false"></div>' +
        '<div class="mv-field"><label for="mv-url">Base URL</label><input id="mv-url" placeholder="https://api.example.com/anthropic" autocomplete="off" spellcheck="false"></div>' +
        '<div class="mv-two">' +
          '<div class="mv-field"><label for="mv-proto">协议</label><select id="mv-proto">' +
            '<option value="anthropic">anthropic（Anthropic Messages）</option>' +
            '<option value="openai-chat">openai-chat（Chat Completions）</option>' +
          '</select></div>' +
          '<div class="mv-field"><label for="mv-key">API Key</label><input id="mv-key" placeholder="sk-..." autocomplete="off" spellcheck="false"></div>' +
        '</div>' +
        '<div class="mv-field"><label for="mv-models">启用模型（每行一个，或逗号分隔）</label><textarea id="mv-models" placeholder="model-a&#10;model-b"></textarea></div>' +
        '<div class="mv-field"><label for="mv-active">默认模型（可留空 = 第一个）</label><input id="mv-active" placeholder="model-a" autocomplete="off" spellcheck="false"></div>' +
        '<div class="mv-foot"><button class="mv-btn" data-mv-cancel>取消</button><button class="mv-btn primary" data-mv-submit>新增</button></div>' +
      '</div>'
    document.body.appendChild(MODAL)
    MODAL.addEventListener('click', (e) => {
      if (e.target === MODAL) { closeAdd(); return }
      if (e.target.closest('[data-mv-cancel]')) closeAdd()
      if (e.target.closest('[data-mv-submit]')) submitAdd()
    })
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && MODAL.classList.contains('on')) closeAdd() })
    return MODAL
  }
  function mv(id) { return ensureModal().querySelector('[id="' + id + '"]') }
  function openAdd() {
    ensureModal()
    mv('mv-name').value = ''; mv('mv-url').value = ''; mv('mv-key').value = ''
    mv('mv-models').value = ''; mv('mv-active').value = ''; mv('mv-proto').value = 'anthropic'
    MODAL.classList.add('on')
    setTimeout(() => mv('mv-name').focus(), 30)
  }
  function closeAdd() { if (MODAL) MODAL.classList.remove('on') }

  async function submitAdd() {
    const name = mv('mv-name').value.trim()
    const baseUrl = mv('mv-url').value.trim()
    const protocol = mv('mv-proto').value
    const key = mv('mv-key').value.trim()
    const rawModels = mv('mv-models').value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
    const models = [...new Set(rawModels)]
    const activeModel = mv('mv-active').value.trim() || models[0] || ''
    if (!/^[A-Za-z0-9_-]+$/.test(name)) { toast('名称只能用字母、数字、下划线、短横线'); return }
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) { toast('Base URL 需以 http(s):// 开头'); return }
    if (!key) { toast('API Key 不能为空'); return }
    if (!models.length) { toast('至少启用一个模型（可稍后在详情页补充）'); return }
    if (activeModel && !models.includes(activeModel)) { toast('默认模型不在启用列表里'); return }
    if (providers()[name]) { toast('供应商「' + name + '」已存在'); return }
    const btn = mv('mv-submit') || MODAL.querySelector('[data-mv-submit]')
    btn.disabled = true; btn.textContent = '写入中…'
    try {
      await backupCredentials()
      const next = JSON.parse(JSON.stringify(CRED))
      const cfg = {
        baseUrl,
        keys: [{ value: key, exhausted: false }],
        activeKeyIndex: 0,
        models,
        activeModel,
        modelVision: {},
      }
      if (protocol !== 'anthropic') cfg.protocol = protocol
      next.providers[name] = cfg
      const wr = await fetch(api('/gateway/file/write'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
      })
      const d = await wr.json().catch(() => ({}))
      if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请刷新后重试' : (d.error || ('HTTP ' + wr.status)))
      closeAdd()
      toast('已新增供应商 ' + name)
      await ensureModels(true)
    } catch (e) {
      toast('新增失败：' + (e.message || e))
    } finally {
      btn.disabled = false; btn.textContent = '新增'
    }
  }

  /* ---------- 写盘辅助与卡片公开 API ---------- */
  async function backupCredentials() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const dir = '.achrives/backups/.claude'
    const bakName = 'credentials.json-' + stamp + '.bak'
    const cr = await fetch(api('/gateway/file/create'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: dir, name: bakName, kind: 'file' }),
    })
    if (!cr.ok) return false
    await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: dir + '/' + bakName, content: JSON.stringify(CRED, null, 2) }),
    })
    return true
  }
  async function AddNewAPIKey(input) {
    const p = input && typeof input === 'object' ? input : {}
    const name = String(p.provider || p.name || '').trim()
    const key = String(p.key || '').trim()
    const baseUrl = String(p.baseUrl || '').trim()
    const protocol = String(p.protocol || '').trim()
    const raw = Array.isArray(p.models) ? p.models : String(p.models || '').split(/[\n,]+/)
    const models = [...new Set(raw.map((s) => String(s).trim()).filter(Boolean))]
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error('provider 名只能用字母、数字、下划线、短横线')
    if (!key) throw new Error('key 不能为空')
    if (!CRED) await readCredentials()
    const next = JSON.parse(JSON.stringify(CRED))
    let cfg = next.providers[name]
    let added
    if (cfg) {
      cfg.keys = Array.isArray(cfg.keys) ? cfg.keys : []
      if (cfg.keys.some((k) => k && k.value === key)) throw new Error('该 Key 已存在于 ' + name)
      cfg.keys.push({ value: key, exhausted: false })
      if (baseUrl) cfg.baseUrl = baseUrl
      if (protocol) cfg.protocol = protocol
      if (models.length) {
        cfg.models = [...new Set([...(cfg.models || []), ...models])]
        if (!cfg.activeModel) cfg.activeModel = cfg.models[0]
      }
      added = 'key'
    } else {
      if (!/^https?:\/\//i.test(baseUrl)) throw new Error('新供应商需要合法的 baseUrl（http/https）')
      if (!models.length) throw new Error('新供应商至少需要一个模型')
      cfg = { baseUrl, keys: [{ value: key, exhausted: false }], activeKeyIndex: 0, models, activeModel: models[0], modelVision: {} }
      if (protocol) cfg.protocol = protocol
      next.providers[name] = cfg
      added = 'provider'
    }
    await ensureModelMeta()
    applyVisionFromMeta(cfg, name, added === 'provider' ? cfg.models : models)
    await backupCredentials()
    const wr = await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
    })
    const d = await wr.json().catch(() => ({}))
    if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请重试' : (d.error || ('HTTP ' + wr.status)))
    await readCredentials()
    renderGridHost()
    if (VIEW.provider === name) loadCatalog(name).catch(() => {})
    return { provider: name, added, keyCount: cfg.keys.length, models: cfg.models, vision: cfg.models.filter((id) => cfg.modelVision && cfg.modelVision[id] === true) }
  }
  async function SyncVision(input) {
    const only = String((input && (input.provider || input.name)) || '').trim()
    if (only && !/^[A-Za-z0-9_-]+$/.test(only)) throw new Error('provider 名不合法')
    if (!CRED) await readCredentials()
    if (!(await ensureModelMeta())) throw new Error('models.dev 元数据不可用，无法判定识图能力')
    const next = JSON.parse(JSON.stringify(CRED))
    const result = {}
    let total = 0
    for (const [pn, cfg] of Object.entries(next.providers || {})) {
      if (only && pn !== only) continue
      if (!cfg || !Array.isArray(cfg.models)) continue
      const changed = applyVisionFromMeta(cfg, pn, cfg.models.map(String))
      total += changed
      result[pn] = { models: cfg.models.length, changed, vision: cfg.models.filter((id) => cfg.modelVision && cfg.modelVision[id] === true) }
    }
    if (only && !result[only]) throw new Error('provider 不存在：' + only)
    if (!total) return result
    await backupCredentials()
    const wr = await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
    })
    const d = await wr.json().catch(() => ({}))
    if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请重试' : (d.error || ('HTTP ' + wr.status)))
    await readCredentials()
    renderGridHost()
    if (VIEW.mode === 'detail') renderModelGrid(modelSection())
    return result
  }

  /* ---------- 宿主接缝 ---------- */
  // 宿主在渲染「模型」列表 / 详情时调用：绑定卡体、提供重渲口与当前视图。
  function modelsAttach(body, ctx) {
    BODY = body
    RERENDER = ctx && ctx.rerender ? ctx.rerender : null
    bindDelegates()
  }
  function modelsRenderDetail(body, ctx) {
    if (VIEW.mode === 'grid') return false
    modelsAttach(body, ctx)
    if (VIEW.mode === 'model') renderModelDetail()
    else renderProviderDetail()
    return true
  }
  function modelsCommand(cmd) {
    if (cmd === 'refresh') return ensureModels(true).then(() => ({}))
    if (cmd === 'openAdd') { openAdd(); return Promise.resolve({}) }
    return Promise.reject(new Error('未注册的命令 ' + cmd))
  }

  // 内联卡：保留原 iframe 卡的全部公开命令（agent 可继续程序化增 Key / 同步识图）
  cardBus.registerInlineCard({
    instanceId: 'floria-models',
    ns: 'floria-models',
    cmds: ['state', 'AddNewAPIKey', 'SyncVision', 'refresh', 'openAdd'],
    handlers: {
      state: () => ({ provider: VIEW.provider || null, providers: Object.keys(providers()) }),
      AddNewAPIKey: (a) => AddNewAPIKey(a),
      SyncVision: (a) => SyncVision(a),
      refresh: () => ensureModels(true).then(() => ({})),
      openAdd: () => { openAdd(); return {} },
    },
  })

  // ---------- 插件卡类接口（与 kind-plugins / kind-apps 同构） ----------
  return {
    title: () => '模型',
    searchPlaceholder: () => '搜索供应商…',
    actionsHtml: () => '<button class="mgr-act" data-mgr-model-act="refresh" title="刷新">' + I.refresh + '</button>' +
      '<button class="mgr-act" data-mgr-model-act="openAdd" title="新增供应商">' + I.dshPlus + '</button>',
    bindActions(body) {
      body.querySelectorAll('[data-mgr-model-act]').forEach((b) => {
        b.addEventListener('click', () => {
          Promise.resolve(modelsCommand(b.dataset.mgrModelAct))
            .catch((e) => toast('操作失败：' + ((e && e.message) || e)))
        })
      })
    },
    // 列表：状态来自模块；网格数据 = 供应商
    gridOpts(v, H) {
      if (LOADING) return { loading: '加载凭据池中…' }
      if (LOAD_ERR) return { error: { message: LOAD_ERR }, onRetry: () => ensureModels(true) }
      return {
        items: modelsItems(v.q),
        empty: '没有匹配的供应商',
        onItem: (key) => H.openDetail(key),
      }
    },
    open(key) { openProvider(key) },
    ensure({ body, ctx, grid }) { GRID_REFRESH = grid || null; modelsAttach(body, ctx); ensureModels(false) },
    detail(body, key, H) { return modelsRenderDetail(body, { rerender: H.rerender }) },
    retry: () => ensureModels(true),
    deactivate() { closeAdd() },
  }
  })()

export {
  modelsKind,
}
