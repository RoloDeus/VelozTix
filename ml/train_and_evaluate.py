import json
import os
import time
from datetime import datetime, timezone

# Configurar MPLCONFIGDIR antes de importar matplotlib/seaborn (evita errores de permisos en Windows)
os.environ['MPLCONFIGDIR'] = os.path.join(os.getcwd(), 'ml', '.mplconfig')
os.makedirs(os.environ['MPLCONFIGDIR'], exist_ok=True)
os.makedirs(os.path.join(os.getcwd(), 'ml', 'artifacts'), exist_ok=True)

import joblib
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import seaborn as sns

from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    auc,
    classification_report,
    confusion_matrix,
    precision_recall_fscore_support,
    roc_auc_score,
    roc_curve,
)
from sklearn.model_selection import StratifiedKFold, cross_validate, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler, label_binarize

FEATURES = [
    'dwell_time',
    'scroll_depth',
    'checkout_fill_time_ms',
    'avg_flight_time_ms',
    'cursor_linearity_index',
    'copy_paste_flag',
    'tab_switch_count',
    'ip_request_frequency_5m',
]

CLASS_LABELS = ['FAN_DECIDIDO', 'COMPRADOR_INDECISO', 'BOT_SCALPER']
MODEL_VERSION = '1.0.0'


def generate_synthetic_dataset(seed: int = 42) -> pd.DataFrame:
    """Genera 3,000 sesiones anonimizadas (0% PII) de las 3 clases conductuales."""
    rng = np.random.default_rng(seed)

    # Clase 0: FAN_DECIDIDO (1200 muestras)
    n_fan = 1200
    fan_df = pd.DataFrame({
        'dwell_time': rng.normal(12000, 3500, n_fan).clip(4000, 35000),
        'scroll_depth': rng.uniform(20, 85, n_fan),
        'checkout_fill_time_ms': rng.normal(4500, 1400, n_fan).clip(1200, 11000),
        'avg_flight_time_ms': rng.normal(130, 30, n_fan).clip(60, 300),
        'cursor_linearity_index': rng.beta(2, 5, n_fan) * 0.65,
        'copy_paste_flag': rng.choice([0, 1], n_fan, p=[0.92, 0.08]),
        'tab_switch_count': rng.poisson(0.25, n_fan).clip(0, 2),
        'ip_request_frequency_5m': rng.poisson(1.2, n_fan).clip(1, 4),
        'target_class': np.zeros(n_fan, dtype=int),
        'class_name': ['FAN_DECIDIDO'] * n_fan,
    })

    # Clase 1: COMPRADOR_INDECISO (1000 muestras)
    n_ind = 1000
    ind_df = pd.DataFrame({
        'dwell_time': rng.normal(48000, 13000, n_ind).clip(28000, 120000),
        'scroll_depth': rng.uniform(65, 100, n_ind),
        'checkout_fill_time_ms': rng.normal(14000, 4200, n_ind).clip(5500, 35000),
        'avg_flight_time_ms': rng.normal(190, 45, n_ind).clip(80, 420),
        'cursor_linearity_index': rng.beta(2, 4, n_ind) * 0.72,
        'copy_paste_flag': rng.choice([0, 1], n_ind, p=[0.85, 0.15]),
        'tab_switch_count': rng.poisson(3.0, n_ind).clip(1, 9),
        'ip_request_frequency_5m': rng.poisson(1.6, n_ind).clip(1, 5),
        'target_class': np.ones(n_ind, dtype=int),
        'class_name': ['COMPRADOR_INDECISO'] * n_ind,
    })

    # Clase 2: BOT_SCALPER (800 muestras)
    n_bot = 800
    bot_df = pd.DataFrame({
        'dwell_time': rng.normal(1200, 500, n_bot).clip(150, 3200),
        'scroll_depth': rng.uniform(0, 20, n_bot),
        'checkout_fill_time_ms': rng.normal(380, 160, n_bot).clip(60, 950),
        'avg_flight_time_ms': rng.normal(18, 8, n_bot).clip(2, 55),
        'cursor_linearity_index': rng.beta(8, 1.5, n_bot).clip(0.75, 0.99),
        'copy_paste_flag': rng.choice([0, 1], n_bot, p=[0.12, 0.88]),
        'tab_switch_count': rng.poisson(0.4, n_bot).clip(0, 5),
        'ip_request_frequency_5m': rng.poisson(12.0, n_bot).clip(4, 30),
        'target_class': np.full(n_bot, 2, dtype=int),
        'class_name': ['BOT_SCALPER'] * n_bot,
    })

    df = pd.concat([fan_df, ind_df, bot_df], ignore_index=True)
    return df.sample(frac=1.0, random_state=seed).reset_index(drop=True)


def plot_confusion_matrix(cm: np.ndarray, out_path: str) -> None:
    plt.style.use('dark_background')
    fig, ax = plt.subplots(figsize=(8, 6.5))
    sns.heatmap(
        cm,
        annot=True,
        fmt='d',
        cmap='viridis',
        xticklabels=CLASS_LABELS,
        yticklabels=CLASS_LABELS,
        cbar=True,
        annot_kws={'size': 13, 'weight': 'bold'},
        ax=ax,
    )
    ax.set_title('VelozTix AI — Matriz de Confusión (Test Set 20%)', fontsize=14, fontweight='bold', color='#10b981', pad=14)
    ax.set_xlabel('Predicción del Modelo', fontsize=11, labelpad=10)
    ax.set_ylabel('Clase Real', fontsize=11, labelpad=10)
    plt.xticks(rotation=15)
    plt.yticks(rotation=0)
    plt.tight_layout()
    plt.savefig(out_path, dpi=300)
    plt.close(fig)


def plot_roc_curves(y_test: np.ndarray, y_proba: np.ndarray, out_path: str) -> dict:
    plt.style.use('dark_background')
    fig, ax = plt.subplots(figsize=(8.5, 6.5))
    y_bin = label_binarize(y_test, classes=[0, 1, 2])
    colors = ['#8b5cf6', '#3b82f6', '#ef4444']
    per_class_auc = {}

    for i, label in enumerate(CLASS_LABELS):
        fpr, tpr, _ = roc_curve(y_bin[:, i], y_proba[:, i])
        roc_val = float(auc(fpr, tpr))
        per_class_auc[label] = round(roc_val, 6)
        ax.plot(fpr, tpr, color=colors[i], lw=2.2, label=f'{label} (AUC = {roc_val:.4f})')

    ax.plot([0, 1], [0, 1], 'k--', color='#71717a', lw=1.2, label='Azar (AUC = 0.5000)')
    ax.set_xlim([-0.01, 1.0])
    ax.set_ylim([0.0, 1.02])
    ax.set_xlabel('Tasa de Falsos Positivos (FPR)', fontsize=11)
    ax.set_ylabel('Tasa de Verdaderos Positivos (TPR / Recall)', fontsize=11)
    ax.set_title('VelozTix AI — Curvas ROC One-vs-Rest (3 Clases)', fontsize=14, fontweight='bold', color='#10b981', pad=14)
    ax.legend(loc='lower right', fontsize=10)
    ax.grid(alpha=0.2)
    plt.tight_layout()
    plt.savefig(out_path, dpi=300)
    plt.close(fig)
    return per_class_auc


def plot_latency_distribution(latencies_ms: np.ndarray, p50: float, p95: float, p99: float, out_path: str) -> None:
    plt.style.use('dark_background')
    fig, ax = plt.subplots(figsize=(8.5, 5.5))
    sns.histplot(latencies_ms, bins=30, kde=True, color='#8b5cf6', ax=ax)
    ax.axvline(p50, color='#10b981', linestyle='--', linewidth=1.8, label=f'p50 = {p50:.2f} ms')
    ax.axvline(p95, color='#f59e0b', linestyle='--', linewidth=1.8, label=f'p95 = {p95:.2f} ms')
    ax.axvline(p99, color='#ec4899', linestyle=':', linewidth=1.8, label=f'p99 = {p99:.2f} ms')
    ax.axvline(80.0, color='#ef4444', linestyle='-', linewidth=2.0, label='SLA Máximo = 80.0 ms')
    ax.set_title('VelozTix AI — Benchmark de Latencia Unitaria (500 Inferencias)', fontsize=14, fontweight='bold', color='#10b981', pad=14)
    ax.set_xlabel('Latencia de Inferencia (ms)', fontsize=11)
    ax.set_ylabel('Frecuencia', fontsize=11)
    ax.legend(loc='upper right', fontsize=9)
    ax.grid(alpha=0.2)
    plt.tight_layout()
    plt.savefig(out_path, dpi=300)
    plt.close(fig)


def main() -> None:
    artifacts_dir = os.path.join('ml', 'artifacts')
    os.makedirs(artifacts_dir, exist_ok=True)

    df = generate_synthetic_dataset(seed=42)
    dataset_path = os.path.join('ml', 'synthetic_dataset.csv')
    df.to_csv(dataset_path, index=False)

    X = df[FEATURES].to_numpy(dtype=np.float64)
    y = df['target_class'].to_numpy(dtype=int)

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.20, random_state=42, stratify=y
    )

    pipeline = Pipeline([
        ('scaler', StandardScaler()),
        ('clf', RandomForestClassifier(
            n_estimators=60,
            max_depth=6,
            random_state=42,
            n_jobs=1,
        )),
    ])

    # Validación cruzada estratificada de 5 pliegues
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    cv_results = cross_validate(
        pipeline,
        X_train,
        y_train,
        cv=cv,
        scoring=['accuracy', 'f1_macro', 'roc_auc_ovr_weighted'],
        n_jobs=1,
    )

    # Entrenamiento final en train (80%)
    pipeline.fit(X_train, y_train)

    # Evaluación en test (20%)
    y_pred = pipeline.predict(X_test)
    y_proba = pipeline.predict_proba(X_test)

    prec, rec, f1, sup = precision_recall_fscore_support(y_test, y_pred, labels=[0, 1, 2], zero_division=0)
    cls_report = classification_report(y_test, y_pred, target_names=CLASS_LABELS, output_dict=True, zero_division=0)
    cm = confusion_matrix(y_test, y_pred, labels=[0, 1, 2])

    roc_auc_macro = float(roc_auc_score(y_test, y_proba, multi_class='ovr', average='macro'))
    roc_auc_weighted = float(roc_auc_score(y_test, y_proba, multi_class='ovr', average='weighted'))

    per_class_auc = plot_roc_curves(y_test, y_proba, os.path.join(artifacts_dir, 'roc_curves_ovr.png'))
    plot_confusion_matrix(cm, os.path.join(artifacts_dir, 'confusion_matrix.png'))

    # Benchmark de latencia unitaria sobre 500 inferencias individuales
    rng = np.random.default_rng(42)
    # Warm-up
    _ = pipeline.predict_proba(X_test[0:1])
    latencies_ms = []
    for _ in range(500):
        idx = int(rng.integers(0, len(X_test)))
        sample = X_test[idx:idx + 1]
        t0 = time.perf_counter()
        _ = pipeline.predict_proba(sample)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)

    lat_arr = np.array(latencies_ms, dtype=np.float64)
    p50 = float(np.percentile(lat_arr, 50))
    p95 = float(np.percentile(lat_arr, 95))
    p99 = float(np.percentile(lat_arr, 99))
    lat_mean = float(np.mean(lat_arr))
    lat_max = float(np.max(lat_arr))

    plot_latency_distribution(
        lat_arr, p50, p95, p99, os.path.join(artifacts_dir, 'latency_distribution.png')
    )

    # Serializar pipeline entrenado
    model_path = os.path.join(artifacts_dir, 'veloz_ai_model.joblib')
    joblib.dump(pipeline, model_path)

    trained_at_utc = datetime.now(timezone.utc).isoformat()

    evaluation_report = {
        'model_version': MODEL_VERSION,
        'trained_at_utc': trained_at_utc,
        'dataset': {
            'total_samples': int(len(df)),
            'train_samples': int(len(X_train)),
            'test_samples': int(len(X_test)),
            'split': '80/20 stratified',
            'seed': 42,
            'pii_columns': 0,
            'features': FEATURES,
        },
        'cv_5fold': {
            'accuracy_mean': round(float(np.mean(cv_results['test_accuracy'])), 6),
            'accuracy_std': round(float(np.std(cv_results['test_accuracy'])), 6),
            'f1_macro_mean': round(float(np.mean(cv_results['test_f1_macro'])), 6),
            'f1_macro_std': round(float(np.std(cv_results['test_f1_macro'])), 6),
            'roc_auc_ovr_weighted_mean': round(float(np.mean(cv_results['test_roc_auc_ovr_weighted'])), 6),
            'roc_auc_ovr_weighted_std': round(float(np.std(cv_results['test_roc_auc_ovr_weighted'])), 6),
        },
        'test_metrics': {
            'accuracy': round(float(cls_report['accuracy']), 6),
            'per_class': {
                CLASS_LABELS[i]: {
                    'precision': round(float(prec[i]), 6),
                    'recall': round(float(rec[i]), 6),
                    'f1_score': round(float(f1[i]), 6),
                    'roc_auc_ovr': per_class_auc[CLASS_LABELS[i]],
                    'support': int(sup[i]),
                }
                for i in range(3)
            },
            'macro_avg': {
                'precision': round(float(cls_report['macro avg']['precision']), 6),
                'recall': round(float(cls_report['macro avg']['recall']), 6),
                'f1_score': round(float(cls_report['macro avg']['f1-score']), 6),
                'roc_auc_ovr': round(roc_auc_macro, 6),
            },
            'weighted_avg': {
                'precision': round(float(cls_report['weighted avg']['precision']), 6),
                'recall': round(float(cls_report['weighted avg']['recall']), 6),
                'f1_score': round(float(cls_report['weighted avg']['f1-score']), 6),
                'roc_auc_ovr': round(roc_auc_weighted, 6),
            },
        },
        'confusion_matrix': {
            'labels': CLASS_LABELS,
            'matrix': cm.tolist(),
        },
        'latency_benchmark_ms': {
            'iterations': 500,
            'mean': round(lat_mean, 4),
            'p50': round(p50, 4),
            'p95': round(p95, 4),
            'p99': round(p99, 4),
            'max': round(lat_max, 4),
            'sla_target_ms': 80.0,
            'sla_passed': bool(p95 < 80.0),
        },
    }

    report_path = os.path.join(artifacts_dir, 'evaluation_report.json')
    with open(report_path, 'w', encoding='utf-8') as f:
        json.dump(evaluation_report, f, indent=2, ensure_ascii=False)

    model_metadata = {
        'model_version': MODEL_VERSION,
        'trained_at_utc': trained_at_utc,
        'algorithm': 'Pipeline(StandardScaler -> RandomForestClassifier(n_estimators=60, max_depth=6, random_state=42, n_jobs=1))',
        'features': FEATURES,
        'class_labels': CLASS_LABELS,
        'thresholds': {
            'bot_probability_threshold': 0.55,
            'hard_guard_fill_time_ms': 800,
            'hard_guard_linearity': 0.80,
            'moderate_risk_probability_threshold': 0.35,
        },
        'metrics_summary': {
            'test_accuracy': evaluation_report['test_metrics']['accuracy'],
            'macro_f1': evaluation_report['test_metrics']['macro_avg']['f1_score'],
            'roc_auc_ovr_weighted': evaluation_report['test_metrics']['weighted_avg']['roc_auc_ovr'],
            'bot_recall': evaluation_report['test_metrics']['per_class']['BOT_SCALPER']['recall'],
            'latency_p50_ms': evaluation_report['latency_benchmark_ms']['p50'],
            'latency_p95_ms': evaluation_report['latency_benchmark_ms']['p95'],
        },
    }

    metadata_path = os.path.join(artifacts_dir, 'model_metadata.json')
    with open(metadata_path, 'w', encoding='utf-8') as f:
        json.dump(model_metadata, f, indent=2, ensure_ascii=False)

    print(f'[VelozTix ML] Modelo serializado en: {model_path}')
    print(f'[VelozTix ML] Metadata guardada en: {metadata_path}')
    print(f'[VelozTix ML] Reporte guardado en: {report_path}')
    print(json.dumps(evaluation_report['test_metrics'], indent=2))
    print(json.dumps(evaluation_report['latency_benchmark_ms'], indent=2))


if __name__ == '__main__':
    main()
