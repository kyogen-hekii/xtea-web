// Prints one line when each test starts and ends, so a hang names its test.
export default class ProbeReporter {
  onTestCaseReady(test) {
    console.log(`START ${new Date().toISOString()} ${test.fullName}`);
  }
  onTestCaseResult(test) {
    console.log(`END ${new Date().toISOString()} ${test.result().state} ${test.fullName}`);
  }
}
