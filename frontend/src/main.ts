import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'

import 'element-plus/dist/index.css'
// Element Plus 深色主题变量：必须引入，且需给 html 加 dark 类
import 'element-plus/theme-chalk/dark/css-vars.css'
import '@/styles/global.css'

import App from './App.vue'
import router from './router'
import { useAppStore } from '@/stores/app'

const app = createApp(App)
const pinia = createPinia()

app.use(pinia)
app.use(router)
app.use(ElementPlus, { locale: zhCn })

// 在挂载前应用主题，避免刷新时先闪一下浅色
useAppStore(pinia).initTheme()

app.mount('#app')
