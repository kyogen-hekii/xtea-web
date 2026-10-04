import { codeMask } from './script-editing';

/** Original Editor 1.3.34 DialogAssistList.java L110–228. Examples are assistance, not a promise that every runtime API is supported. */
const instanceMethods =
  'cancelWithMessage(message)|callFunction(functionID)|commit()|rollback()|getFunctionID()|getParmMap()|getReturnMap()|setProcessLog(text)|createTableOperator(operation, tableID)|createTableOperator(sql)|createTableEvaluator(tableID)|getFieldObjectByID(tableID, fieldID)|getUserValueOf(dataSourceName)|setUserValueOf(dataSourceName, value)|getVariant(variantID)|setVariant(variantID, value)|setStatusMessage(message)|executeScript(text)'.split(
    '|',
  );
const sessionMethods =
  'getDatabaseName()|getDatabaseUser()|getDatabasePassword()|getFileFolder()|getFileName()|getImageFileFolder()|getOutputFolder()|getAdminEmail()|getSessionID()|getUserEmployeeNo()|getUserEmailAddress()|getUserID()|getUserName()|getAttribute(attributeID)|setAttribute(attributeID, value)|getFunctionName(functionID)|getSubDBListSize()|getSubDBName(index)|getSubDBUser(index)|getSubDBPassword(index)|getSystemProperty(propertyID)|compressTable(tableID)|createTableOperator(sql)|createTableOperator(operation, tableID)|commit()|rollback()|decodeBase64StringToByteArray(value)|encodeByteArrayToBase64String(byteArray)|getTableName(tableID)|getFieldName(tableID, fieldID)|getFieldType(tableID, fieldID)|getFieldSize(tableID, fieldID)|getFieldDecimal(tableID, fieldID)|copyFile(originalName, newName)|existsFile(fileName)|deleteFile(fileName)|renameFile(currentName, newName)|createExcelFileOperator(fileName)|createTextFileOperator(operation, fileName, separator, charset)|getAnnualExchangeRate(currency, fYear, type)|getMonthlyExchangeRate(currency, fYear, mSeq, type)|getMonthlyExchangeRate(currency, date, type)|getNextNumber(numberID)|setNextNumber(numberID, value)|getSystemVariantFloat(variantID)|getSystemVariantInteger(variantID)|getSystemVariantString(variantID)|setSystemVariant(variantID, value)|getTaxAmount(date, amount)|getTaxAmount(date, amount, kbKazei)|getUserVariantDescription(variantID, value)|getDaysBetweenDates(dateFrom, dateThru, countType, kbCalendar)|getMinutesBetweenTimes(timeFrom, timeThru)|getOffsetDate(date, days, countType, kbCalendar)|getOffsetDateTime(date, time, minutes, countType, kbCalendar)|formatTime(time)|getOffsetYearMonth(yearMonth, months)|getTimeStamp()|getThisMonth()|getToday()|isOffDate(date, kbCalendar)|isValidDate(date)|isValidDateFormat(date, separator)|isValidTime(time, format)|getFYearOfDate(date)|getMSeqOfDate(date)|getErrorOfAccountDate(date)|getYearMonthOfFYearMSeq(fYearMSeq)|executeProgram(programName)|browseFile(fileName)|editFile(fileName)|sendMail(addressFrom, addressTo, addressCc, subject, message, fileName, attachedName, charset)|startProgress(text, max)|incrementProgress()|endProgress()|getOptionDialog()|getInputDialog()|getCheckListDialog()|getDigestedValue(value, algorithm, expand, salt)|getRandomString(length, characters)|requestWebService(uri, encoding)|createWebServiceRequest(uri, encoding)|parseStringToGetXmlDocument(data, encoding)|parseXmlDocumentToGetString(document)|createXmlDocument(name)|createXmlNode(document, name)|getXmlNode(node, name)|getXmlNodeList(node, name)|getXmlNodeContent(node, name)|createJsonObject(text)|createJsonArray(text)|getJsonObject(object, key)|getJsonObject(array, index)|showDialogToChooseFile(fileExtention, directory, defaultFile)|copyTableRecords(fromFile, toFile, processType, count, isToCommitEachTime)|getLastDateOfTheYearMonth(yearMonth)|getMonthsBetweenYearMonths(yearMonthFrom, yearMonthThru)'.split(
    '|',
  );

export function apiSuggestions(sharedText: string, allowInstance: boolean): string[] {
  const mask = codeMask(sharedText);
  const functions = [...mask.matchAll(/\bfunction\s+([\w$]+)\s*\(([^)]*)\)/g)].map(
    (m) => m[1] + '(' + m[2]!.trim() + ')',
  );
  return [
    ...new Set([
      ...functions,
      ...sessionMethods.map((m) => 'session.' + m),
      ...(allowInstance ? instanceMethods.map((m) => 'instance.' + m) : []),
    ]),
  ];
}

export function completionPrefix(
  text: string,
  caret: number,
): { from: number; prefix: string } | undefined {
  const mask = codeMask(text);
  if (mask.slice(caret - 1, caret) === ' ' && text[caret - 1] !== ' ') return;
  const match = /(?:[\w$]+\.)?[\w$]*$/.exec(mask.slice(0, caret));
  if (!match) return;
  return { from: caret - match[0].length, prefix: match[0] };
}
