"""Evaluate isolated process summaries offline, not in routine checks."""
import argparse
from collections import defaultdict
import json
import math

# Same units and order as the README budget column.
BUDGETS = {
    'short-full': (5.4, 9.6, 172, 136),
    'short-edited-full': (6.2, 10.2, 157, 136),
    'short-incremental': (0.125, 0.143, 5100, 136),
    'long-full': (17.6, 25.4, 53, 146),
    'long-edited-full': (17.5, 24.9, 53, 148),
    'long-incremental': (0.510, 0.562, 1839, 146),
    'long-direct': (0.531, 0.565, 1797, 137),
}
METRICS = ('p50Ms', 'p95Ms', 'opsPerSec', 'peakRssMiB')


def evaluate(lines, targets):
    groups = defaultdict(list)
    for line in lines:
        row = json.loads(line)
        target, name = row.get('target', 'reference'), row['name']
        if target not in targets or name not in BUDGETS or (row['warmup'], row['count']) != (60, 240):
            raise ValueError(f'unexpected summary: {line.strip()}')
        values = [row[key] for key in METRICS[:3]] + [row['peakRssKiB'] / 1024]
        if not all(math.isfinite(v) and v > 0 for v in values):
            raise ValueError(f'invalid metric: {line.strip()}')
        groups[target, name].append(values)

    failed = False
    for target in targets:
        for name, limits in BUDGETS.items():
            rows = groups[target, name]
            if len(rows) != 5:
                raise ValueError(f'{target} {name}: expected five process summaries, got {len(rows)}')
            worst = [(min if i == 2 else max)(column) for i, column in enumerate(zip(*rows))]
            print(target, name, *(f'{v:.6g}' for v in worst))
            for i, (metric, value, budget) in enumerate(zip(METRICS, worst, limits)):
                if (value < budget if i == 2 else value > budget):
                    print(f'MISS {target} {name} {metric}: {value:.6g} {"<" if i == 2 else ">"} {budget}')
                    failed = True
    return int(failed)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('summaries', type=argparse.FileType())
    parser.add_argument('--reference', action='store_true')
    args = parser.parse_args()
    try:
        raise SystemExit(evaluate(args.summaries, ('reference',) if args.reference else ('native', 'wasm')))
    except (ValueError, KeyError, TypeError) as error:
        parser.exit(2, f'{error}\n')
