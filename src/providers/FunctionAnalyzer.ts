// FunctionAnalyzer.ts
import * as vscode from 'vscode';

export interface FunctionAnalyzer
{
    readonly id: string;

    canHandle(
        document: vscode.TextDocument
    ): boolean;

    getSymbols(
        document: vscode.TextDocument
    ): Promise<vscode.DocumentSymbol[] | undefined>;
}