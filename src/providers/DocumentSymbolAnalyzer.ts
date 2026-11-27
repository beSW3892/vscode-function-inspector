// DocumentSymbolAnalyzer.ts
import * as vscode from 'vscode';
import { FunctionAnalyzer } from './FunctionAnalyzer';


export class DocumentSymbolAnalyzer
implements FunctionAnalyzer
{
    readonly id = "document-symbol";

    canHandle(_document: vscode.TextDocument): boolean
    {
        return true;
    }

    async getSymbols(
        document: vscode.TextDocument
    )
    {
        const symbols =
            await vscode.commands.executeCommand<
                vscode.DocumentSymbol[]
            >(
                "vscode.executeDocumentSymbolProvider",
                document.uri
            );

        return symbols;
    }
}