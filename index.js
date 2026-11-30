/**
 * 根入口 = 转发到 lib/index.js。
 *
 * 为什么需要这个文件：loader 的 entry 路径在安装时就固化成
 * `<包目录>/index.js`，之后即使 package.json 的 main 改了也不会重算。
 * 保留一个薄转发可以让两条路径都能加载，避免「装完必须重启才能生效」
 * 以及重载时报「磁盘降级失败」。
 */
export * from './lib/index.js';
