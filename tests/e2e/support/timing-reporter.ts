import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
  TestStep,
} from '@playwright/test/reporter';

// Opt-in via --reporter=list,./tests/e2e/support/timing-reporter.ts on a narrow run.
// Hooks/fixtures are inclusive: children can overlap and must not be added to parents.
export default class TimingReporter implements Reporter {
  private beforeRun = performance.now();
  private firstCase: number | undefined;
  private lastCase: number | undefined;
  private spans = new Map<string, { count: number; ms: number }>();

  onTestBegin() {
    this.firstCase ??= performance.now();
  }

  onTestEnd() {
    this.lastCase = performance.now();
  }

  onStepEnd(_test: TestCase, _result: TestResult, step: TestStep) {
    if (!['fixture', 'hook', 'test.step'].includes(step.category) || step.duration < 0) return;
    const name = `${step.category}: ${step.title}`;
    const span = this.spans.get(name) ?? { count: 0, ms: 0 };
    span.count++;
    span.ms += step.duration;
    this.spans.set(name, span);
  }

  onEnd(result: FullResult) {
    console.log(
      'XTEA_BROWSER_TIMING ' +
        JSON.stringify({
          status: result.status,
          beforeFirstCaseMs: this.firstCase === undefined ? null : this.firstCase - this.beforeRun,
          afterLastCaseMs: this.lastCase === undefined ? null : performance.now() - this.lastCase,
          inclusiveSteps: Object.fromEntries(this.spans),
        }),
    );
  }
}
