#!/bin/sh
# MyNet - 网络连接诊断脚本 (POSIX sh，兼容 OpenWrt BusyBox ash)
# 节点与防火墙权威诊断请优先使用: mynet route doctor / mynet firewall doctor

set -eu

if [ $# -lt 1 ]; then
    echo "用法: $0 <target_host> [target_port]"
    echo "示例: $0 192.168.0.2"
    echo "示例: $0 192.168.0.2 22"
    exit 1
fi

TARGET_HOST="$1"
TARGET_PORT="${2:-}"

printf '=== 网络连接诊断: %s ===\n' "$TARGET_HOST"

echo "[1/3] 测试 ICMP 连通性..."
if ping -c 3 -W 2 "$TARGET_HOST" >/dev/null 2>&1; then
    echo "OK: ICMP ping 成功"
else
    echo "FAIL: ICMP ping 失败"
fi

if [ -n "$TARGET_PORT" ]; then
    printf '[2/3] 测试 TCP 端口 %s...\n' "$TARGET_PORT"
    if command -v nc >/dev/null 2>&1; then
        PORT_OK=0
        if nc --help 2>&1 | grep -q -- '-z'; then
            if nc -z -w 3 "$TARGET_HOST" "$TARGET_PORT" >/dev/null 2>&1; then
                PORT_OK=1
            fi
        else
            # OpenWrt BusyBox nc 仅支持 nc IPADDR PORT，用 3 秒看门狗避免挂死
            nc "$TARGET_HOST" "$TARGET_PORT" </dev/null >/dev/null 2>&1 &
            NC_PID=$!
            (sleep 3; kill "$NC_PID" 2>/dev/null) &
            TIMER_PID=$!
            NC_RC=0
            wait "$NC_PID" 2>/dev/null || NC_RC=$?
            kill "$TIMER_PID" 2>/dev/null || true
            wait "$TIMER_PID" 2>/dev/null || true
            [ "$NC_RC" -eq 0 ] && PORT_OK=1
        fi
        if [ "$PORT_OK" -eq 1 ]; then
            printf 'OK: TCP 端口 %s 可达\n' "$TARGET_PORT"
        else
            printf 'FAIL: TCP 端口 %s 不可达\n' "$TARGET_PORT"
        fi
    else
        echo "WARN: nc 命令不可用，跳过端口测试"
    fi
fi

echo "[3/3] 路由追踪..."
if command -v traceroute >/dev/null 2>&1; then
    traceroute -m 10 -w 2 "$TARGET_HOST" 2>&1 | head -n 15
elif command -v tracepath >/dev/null 2>&1; then
    tracepath "$TARGET_HOST" 2>&1 | head -n 15
else
    echo "WARN: traceroute/tracepath 命令不可用"
fi

if command -v mynet >/dev/null 2>&1; then
    echo "提示: 可运行 'mynet route doctor' 与 'mynet firewall doctor' 获取完整诊断"
fi
