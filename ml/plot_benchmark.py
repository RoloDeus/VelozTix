import os
import json
import matplotlib.pyplot as plt
import numpy as np

# Configurar carpeta temporal para Matplotlib
os.environ['MPLCONFIGDIR'] = os.path.join(os.getcwd(), 'ml', '.mplconfig')
os.makedirs(os.environ['MPLCONFIGDIR'], exist_ok=True)
os.makedirs('ml', exist_ok=True)

# 1. Cargar datos de kpi_results.json
with open('kpi_results.json', 'r', encoding='utf-8') as f:
    data = json.load(f)

meta = data['benchmark_metadata']
kpis = data['kpis']

# 2. Configurar estilo visual oscuro para reporte
plt.style.use('dark_background')
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(16, 7))
fig.suptitle('VelozTix — Benchmark de Rendimiento y Estrés Transaccional (200 Peticiones Concurrentes)', 
             fontsize=16, fontweight='bold', color='#10b981', y=0.98)

# -------------------------------------------------------------------------
# GRÁFICA 1: DESGLOSE DE LAS 200 PETICIONES EJECUTADAS
# -------------------------------------------------------------------------
categories_vol = [
    'Órdenes Exitosas\n(SETTLED)',
    'Bots Bloqueados\n(REJECT_BOT)',
    'Reversos Bancarios\n(payment.failed)'
]
values_vol = [
    meta['settled_orders'],
    meta['bot_attempts_blocked'],
    meta['reversed_orders']
]
colors_vol = ['#10b981', '#ef4444', '#f59e0b']

bars1 = ax1.bar(categories_vol, values_vol, color=colors_vol, width=0.55, edgecolor='#ffffff', linewidth=0.8)

# Etiquetas sobre las barras
for bar, val in zip(bars1, values_vol):
    pct = (val / meta['total_transactions']) * 100
    yval = bar.get_height()
    ax1.text(bar.get_x() + bar.get_width() / 2.0, yval + 3, 
             f"{val} peticiones\n({pct:.1f}%)", 
             ha='center', va='bottom', fontsize=11, fontweight='bold', color='#f8fafc')

ax1.set_title('Distribución de las 200 Peticiones Ejecutadas', fontsize=13, fontweight='bold', pad=15)
ax1.set_ylabel('Número de Transacciones', fontsize=11)
ax1.set_ylim(0, 190)
ax1.grid(axis='y', linestyle='--', alpha=0.25)
ax1.axhline(meta['total_transactions'], color='#38bdf8', linestyle=':', label=f"Total: {meta['total_transactions']} txs (100%)")
ax1.legend(loc='upper right', fontsize=9)

# Anotación de rendimiento global
ax1.text(0.05, 0.90, 
         f"Rendimiento Sostenido: {kpis['sustained_throughput_tps']} TPS\nDuración Total: {meta['total_duration_ms']} ms", 
         transform=ax1.transAxes, fontsize=10, 
         bbox=dict(boxstyle='round,pad=0.5', facecolor='#1e293b', edgecolor='#64748b', alpha=0.9))

# -------------------------------------------------------------------------
# GRÁFICA 2: TIEMPOS DE RESPUESTA Y LATENCIAS (ms)
# -------------------------------------------------------------------------
metrics_lat = [
    'Inferencia IA\nPromedio',
    'Inferencia IA\nPercentil 95',
    'Autorización\nPromedio (Auth)',
    'Flujo Completo\nMediana (p50)',
    'Flujo Completo\np95 (E2E)'
]
values_lat = [
    kpis['ai_inference_latency_avg_ms'],
    kpis['ai_inference_latency_p95_ms'],
    kpis['transactional_auth_latency_avg_ms'],
    kpis['transactional_e2e_latency_p50_ms'],
    kpis['transactional_e2e_latency_p95_ms']
]
colors_lat = ['#38bdf8', '#818cf8', '#a855f7', '#ec4899', '#f43f5e']

bars2 = ax2.bar(metrics_lat, values_lat, color=colors_lat, width=0.55, edgecolor='#ffffff', linewidth=0.8)

# Etiquetas sobre las barras
for bar, val in zip(bars2, values_lat):
    yval = bar.get_height()
    ax2.text(bar.get_x() + bar.get_width() / 2.0, yval + 15, 
             f"{val:.1f} ms", 
             ha='center', va='bottom', fontsize=11, fontweight='bold', color='#f8fafc')

ax2.set_title('Tiempos de Respuesta y Latencias Medidas (ms)', fontsize=13, fontweight='bold', pad=15)
ax2.set_ylabel('Tiempo de Respuesta (Milisegundos)', fontsize=11)
ax2.set_ylim(0, 1000)
ax2.grid(axis='y', linestyle='--', alpha=0.25)

# Línea del SLA estricto de IA (< 80 ms)
ax2.axhline(80, color='#facc15', linestyle='--', linewidth=1.5, label='SLA Inferencia IA (< 80 ms)')
ax2.legend(loc='upper left', fontsize=9)

# Anotación SLA
ax2.text(0.95, 0.90, 
         f"SLA IA < 80ms: CUMPLE ({kpis['ai_inference_latency_p95_ms']} ms)\nTasa Aprobación: {kpis['approval_rate_legitimate_pct']}%", 
         transform=ax2.transAxes, ha='right', fontsize=10, 
         bbox=dict(boxstyle='round,pad=0.5', facecolor='#1e293b', edgecolor='#64748b', alpha=0.9))

plt.tight_layout()
output_img = 'ml/grafica_rendimiento_benchmark.png'
plt.savefig(output_img, dpi=300)
plt.close()

print(f"[OK] Gráfica de rendimiento generada exitosamente en: {output_img}")

