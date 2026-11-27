// extension.ts
import * as vscode from 'vscode';
import { ProviderRegistry } from './providers/ProviderRegistry';
import { DocumentSymbolAnalyzer } from './providers/DocumentSymbolAnalyzer';
import { FunctionProvider } from './FunctionProvider';
import { FileItem } from './FileItem';
import { SymbolItem } from './SymbolItem';
import { DisplayOptions } from './DisplayOptions';

export async function activate(
    context:
        vscode.ExtensionContext
)
{
	function isFunctionSymbol(
		symbol: vscode.DocumentSymbol
	): boolean
	{
		return (
			symbol.kind === vscode.SymbolKind.Function ||
			symbol.kind === vscode.SymbolKind.Method ||
			symbol.kind === vscode.SymbolKind.Constructor
		);
	}

    const registry =
    new ProviderRegistry();

	registry.register(
		new DocumentSymbolAnalyzer()
	);

	const provider =
		new FunctionProvider(
			registry
		);

	await vscode.commands.executeCommand(
		'setContext',
		'functionInspector.hasProviderWarning',
		false
	);
	
	await vscode.commands.executeCommand(
        'setContext',
        'functionInspector.showDetails',
        true
    );

    await vscode.commands.executeCommand(
        'setContext',
        'functionInspector.showParameters',
        true
    );

    await vscode.commands.executeCommand(
        'setContext',
        'functionInspector.showPaths',
        true
    );

	await vscode.commands.executeCommand(
		'setContext',
		'functionInspector.showSummary',
		true
	);

    const tree =
    vscode.window.createTreeView(
        'functionInspectorSidebar',
        {
            treeDataProvider:provider,
			canSelectMany:true,
			showCollapseAll: true
        }
    );

	provider.setView(tree);

	let refreshTimer: ReturnType<typeof setTimeout> | undefined;

    context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(
			() =>
			{
				provider.refresh();
			}
		),

		tree.onDidChangeSelection(
			event =>
			{
				provider.setSelectedFiles(
					event.selection.filter(
						(item): item is FileItem =>
							item instanceof FileItem
					)
				);
			}
		),

		vscode.workspace.onDidChangeTextDocument(
			e =>
			{
				provider.clearCache(
					e.document.uri
				);

				if(refreshTimer)
				{
					clearTimeout(refreshTimer);
				}

				refreshTimer = setTimeout(
					() =>
					{
						refreshTimer = undefined;
						provider.refresh();
					},
					250
				);
			}
		),

		vscode.commands.registerCommand( //openFile
			'functionInspector.openFile',
			async (item:FileItem) =>
		{
			await vscode.window.showTextDocument(
				item.uri
			);
		}),

		vscode.commands.registerCommand( // compareFunctions
			'functionInspector.compareFunctions',
			async () =>
			{
				const selected =
					tree.selection.filter(
						(i): i is SymbolItem =>
							i instanceof SymbolItem &&
							isFunctionSymbol(i.symbol)
					);

				if(selected.length !== 2)
				{
					vscode.window.showWarningMessage(
						'Select exactly 2 functions.'
					);

					return;
				}

				await provider.compare(
					selected[0],
					selected[1]
				);

				vscode.window.showInformationMessage(
					'Comparing Functions'
				);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.selectFunction',
			async (
				item: SymbolItem
			) =>
			{
				if(!isFunctionSymbol(item.symbol))
				{
					return;
				}

				const editor =
					await vscode.window.showTextDocument(
						item.uri
					);

				editor.selection =
					new vscode.Selection(
						item.symbol.range.start,
						item.symbol.range.end
					);

				editor.revealRange(
					item.symbol.range
				);

				vscode.window.showInformationMessage(
					`Selected Function: ${item.symbol.name}`
				);
			}
		),

		vscode.commands.registerCommand( // copyFunctions
			'functionInspector.copyFunctions',
			async () =>
			{
				const selected =
					tree.selection.filter(
							(item): item is SymbolItem =>
								item instanceof SymbolItem &&
								isFunctionSymbol(item.symbol)
						);

				if(selected.length === 0)
				{
					vscode.window.showWarningMessage(
						'Select at least one function.'
					);

					return;
				}

				const parts:string[] = [];

				for(const item of selected)
				{
					const document =
						await vscode.workspace.openTextDocument(
							item.uri
						);

					parts.push(
						document.getText(
							item.symbol.range
						)
					);
				}

				await vscode.env.clipboard.writeText(
					parts.join('\n\n')
				);

				const noun =
					selected.length === 1
						? 'function'
						: 'functions';

				vscode.window.showInformationMessage(
					`Copied ${selected.length} ${noun}.`
				);
			}
		),

		vscode.commands.registerCommand( // showFile
			'functionInspector.showFile',
			async () =>
			{
				await provider.setFileMode();
			}
		),

		vscode.commands.registerCommand( // showFolder
			'functionInspector.showFolder',
			async () =>
			{
				await provider.setFolderMode();
			}
		),

		vscode.commands.registerCommand( // refresh
			'functionInspector.refresh',
			() =>
			{
				provider.refresh(true);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.showProviderWarning',
			() =>
			{
				vscode.window.showWarningMessage(
					provider.getProviderWarningMessage()
				);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.clearProviderWarning',
			async () =>
			{
				await provider.clearProviderWarning();
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.excludeFiles',
			async () =>
			{
				const value =
					await vscode.window.showInputBox({
						prompt: 'Exclude files from workspace scans',
						placeHolder: '**/node_modules/**, **/*.generated.ts',
						value: provider.getExcludePatterns().join(', ')
					});

				if(value === undefined)
				{
					return;
				}

				const patterns =
					[...new Set(
						value.split(',')
							.map(pattern => pattern.trim())
							.filter(Boolean)
					)];

				await context.workspaceState.update(
					'functionInspector.excludePatterns',
					patterns
				);

				provider.setExcludePatterns(patterns);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.settings',
			async () =>
			{
				const current = provider.getDisplayOptions();
				const items: Array<
					vscode.QuickPickItem & {
						option: keyof DisplayOptions;
					}
				> = [
					{
						label: 'Function details',
						option: 'showDetails',
						picked: current.showDetails
					},
					{
						label: 'Parameters',
						option: 'showParameters',
						picked: current.showParameters
					},
					{
						label: 'Paths',
						option: 'showPaths',
						picked: current.showPaths
					},
					{
						label: 'Summary',
						option: 'showSummary',
						picked: current.showSummary
					}
				];

				const selected =
					await vscode.window.showQuickPick(
						items,
						{
							canPickMany: true,
							placeHolder: 'Checked options are enabled'
						}
					);

				if(selected === undefined)
				{
					return;
				}

				const enabled = new Set(
					selected.map(item => item.option)
				);
				const options: DisplayOptions = {
					showDetails: enabled.has('showDetails'),
					showParameters: enabled.has('showParameters'),
					showPaths: enabled.has('showPaths'),
					showSummary: enabled.has('showSummary')
				};

				provider.setDisplayOptions(options);

				await Promise.all([
					vscode.commands.executeCommand(
						'setContext',
						'functionInspector.showDetails',
						options.showDetails
					),
					vscode.commands.executeCommand(
						'setContext',
						'functionInspector.showParameters',
						options.showParameters
					),
					vscode.commands.executeCommand(
						'setContext',
						'functionInspector.showPaths',
						options.showPaths
					),
					vscode.commands.executeCommand(
						'setContext',
						'functionInspector.showSummary',
						options.showSummary
					)
				]);
			}
		),

        vscode.commands.registerCommand( // showFunctions
            'functionInspector.showFunctions',
            async () =>
            {
                provider.refresh();

                await vscode.commands.executeCommand(
                    'workbench.view.extension.functionInspectorContainer'
                );
            }
        ),

        vscode.commands.registerCommand(
			'functionInspector.jump',
			async (
				item: SymbolItem
			) =>
			{
				const editor =
					await vscode.window.showTextDocument(
						item.uri
					);

				editor.selection =
					new vscode.Selection(
						item.symbol.selectionRange.start,
						item.symbol.selectionRange.start
					);

				editor.revealRange(
					item.symbol.range
				);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.toggleDetails',
			async () =>
			{
				const enabled =
					provider.toggleDetails();

				await vscode.commands.executeCommand(
					'setContext',
					'functionInspector.showDetails',
					enabled
				);
			}
		),

		vscode.commands.registerCommand( // toggleParameters
			'functionInspector.toggleParameters',
			async () =>
			{
				const enabled =
					provider.toggleParameters();

				await vscode.commands.executeCommand(
					'setContext',
					'functionInspector.showParameters',
					enabled
				);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.togglePaths',
			async () =>
			{
				const enabled =
					provider.togglePaths();

				await vscode.commands.executeCommand(
					'setContext',
					'functionInspector.showPaths',
					enabled
				);
			}
		),

		vscode.commands.registerCommand(
			'functionInspector.toggleSummary',
			async () =>
			{
				const enabled =
					provider.toggleSummary();

				await vscode.commands.executeCommand(
					'setContext',
					'functionInspector.showSummary',
					enabled
				);
			}
		),
    );

	provider.setExcludePatterns(
		context.workspaceState.get<string[]>(
			'functionInspector.excludePatterns',
			[]
		)
	);

	context.subscriptions.push({
		dispose: () =>
		{
			if(refreshTimer)
			{
				clearTimeout(refreshTimer);
			}
		}
	});
}