/**
 * How a Python test file is run: by pytest where the project's Python has it, which runs unittest's tests too, else by
 * unittest, which every Python has. One program either way, so what is looked up is looked up where the tests run.
 * unittest writes no report of its own: this writes it in the form pytest's has (JUnit), a file that does not load as a
 * failed test under the file's name.
 */
export const PYTHON_TESTS = `
import importlib.util, os, sys
report, files = sys.argv[1], sys.argv[2:]
if importlib.util.find_spec("pytest"):
    import pytest
    sys.exit(pytest.main(["-q", "-p", "no:cacheprovider", "--junitxml=" + report, *files]))
import unittest
from xml.sax.saxutils import escape
attribute = lambda text: '"' + escape("".join(c if c >= " " else " " for c in text), {'"': "&quot;"}) + '"'
seen = {}
def note(test, state, error=None):
    test = getattr(test, "test_case", test)
    said = "" if error is None else error if isinstance(error, str) else error[0].__name__ + ": " + str(error[1])
    if seen.get(test.id(), ("pass",))[0] != "fail":
        seen[test.id()] = (state, said, getattr(test, "_testMethodName", test.id()))
class Result(unittest.TestResult):
    def addSuccess(self, test): note(test, "pass")
    def addFailure(self, test, error): note(test, "fail", error)
    def addError(self, test, error): note(test, "fail", error)
    def addSkip(self, test, reason): note(test, "skip", reason)
    def addExpectedFailure(self, test, error): note(test, "pass")
    def addUnexpectedSuccess(self, test): note(test, "fail", "passed, and was expected to fail")
    def addSubTest(self, test, sub, error):
        if error is not None: note(test, "fail", error)
sys.path.extend(os.path.dirname(os.path.abspath(f)) for f in files)
suite = unittest.TestSuite(unittest.defaultTestLoader.loadTestsFromName(os.path.splitext(os.path.normpath(f))[0].replace(os.sep, ".")) for f in files)
suite.run(Result())
if not seen:
    sys.exit("pytest is not installed for " + sys.executable + ", and unittest finds no test in " + ", ".join(files))
cell = lambda state, said: "" if state == "pass" else "<skipped/>" if state == "skip" else "<failure message=" + attribute(said) + "/>"
with open(report, "w", encoding="utf-8") as out:
    out.write("<testsuite>" + "".join("<testcase name=" + attribute(name) + ">" + cell(state, said) + "</testcase>" for state, said, name in seen.values()) + "</testsuite>")
`;
