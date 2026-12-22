<?php

declare(strict_types=1);

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;

uses(RefreshDatabase::class);

beforeEach(function () {
    $this->owner = User::query()->create(['name' => 'Owner', 'email' => 'dependencies@example.test']);
    $this->actingAs($this->owner);
    $this->board = $this->postJson('/api/boards', ['title' => 'Delivery'])->assertCreated()->json('data.id');
    $this->column = $this->postJson("/api/boards/$this->board/columns", ['title' => 'Plan'])->assertCreated()->json('data.id');
    $this->url = "/api/columns/$this->column/cards";
    $this->a = $this->postJson($this->url, ['title' => 'A'])->assertCreated()
        ->assertJsonPath('data.dependency_ids', [])->assertJsonPath('data.blocked', false)->json('data.id');
    $this->b = $this->postJson($this->url, ['title' => 'B', 'dependency_ids' => [$this->a]])->assertCreated()
        ->assertJsonPath('data.dependency_ids', [$this->a])->assertJsonPath('data.blocked', true)->json('data.id');
});

it('blocks completion until every active prerequisite is done and rolls back invalid writes', function () {
    $this->postJson($this->url, ['title' => 'Invalid', 'completed' => true, 'dependency_ids' => [$this->a]])->assertUnprocessable();
    $this->getJson($this->url)->assertJsonCount(2, 'data');
    $this->patchJson("$this->url/$this->b", ['completed' => true, 'title' => 'Invalid'])
        ->assertUnprocessable()->assertJsonValidationErrors('completed');
    $this->getJson("$this->url/$this->b")->assertJsonPath('data.title', 'B');
    $c = $this->postJson($this->url, ['title' => 'C', 'dependency_ids' => [$this->a, $this->b]])->json('data.id');
    $this->patchJson("$this->url/$this->a", ['completed' => true])->assertOk();
    $this->getJson("/api/boards/$this->board")->assertJsonPath('data.columns.0.cards.1.blocked', false)
        ->assertJsonPath('data.columns.0.cards.2.blocked', true);
    $this->patchJson("$this->url/$this->b", ['completed' => true])->assertOk();
    $this->getJson("$this->url/$c")->assertJsonPath('data.blocked', false);
    $this->patchJson("$this->url/$this->b", ['completed' => false])->assertOk();
    $this->getJson("$this->url/$c")->assertJsonPath('data.blocked', true);
    $this->patchJson("$this->url/$c", ['dependency_ids' => [], 'completed' => true])->assertOk()->assertJsonPath('data.blocked', false);
});

it('preserves links across moves and rejects a client override of the computed status', function () {
    $target = $this->postJson("/api/boards/$this->board/columns", ['title' => 'Done'])->json('data.id');
    $this->postJson("/api/cards/$this->b/move", [
        'column_id' => $target,
        'previous_card_id' => null,
        'next_card_id' => null,
    ])->assertOk()->assertJsonPath('data.blocked', true)->assertJsonPath('data.dependency_ids', [$this->a]);
    $url = "/api/columns/$target/cards/$this->b";
    $this->patchJson($url, ['blocked' => false, 'completed' => true])->assertUnprocessable();
    $this->patchJson($url, ['completed' => true])->assertUnprocessable();
    $this->deleteJson("/api/boards/$this->board/columns/$this->column")->assertNoContent();
    $this->getJson($url)->assertJsonPath('data.blocked', false)->assertJsonPath('data.dependency_ids', []);
});

it('rejects direct and transitive cycles, invalid ids and stale changes', function () {
    $c = $this->postJson($this->url, ['title' => 'C', 'dependency_ids' => [$this->b]])->json('data.id');
    foreach ([[$this->a], [$this->b], [$c], [$c, $c], [0], ['2'], [99999999]] as $ids) {
        $this->patchJson("$this->url/$this->a", ['dependency_ids' => $ids])->assertUnprocessable();
    }
    $this->patchJson("$this->url/$this->b", ['dependency_ids' => [], 'base' => ['dependency_ids' => []]])->assertConflict();
    $this->getJson("$this->url/$this->b")->assertJsonPath('data.dependency_ids', [$this->a]);
});

it('keeps links within the board and requires edit permission', function () {
    $other = $this->postJson('/api/boards', ['title' => 'Other'])->json('data.id');
    $column = $this->postJson("/api/boards/$other/columns", ['title' => 'Other'])->json('data.id');
    $foreign = $this->postJson("/api/columns/$column/cards", ['title' => 'Other'])->json('data.id');
    $this->patchJson("$this->url/$this->b", ['dependency_ids' => [$foreign]])->assertUnprocessable();
    $viewer = User::query()->create(['name' => 'Viewer', 'email' => 'viewer@example.test']);
    $this->postJson("/api/boards/$this->board/members", ['email' => $viewer->email, 'role' => 'viewer'])->assertCreated();
    $this->actingAs($viewer)->patchJson("$this->url/$this->b", ['dependency_ids' => []])->assertForbidden();
});

it('ignores inactive prerequisites and prevents hidden cycles through the archive', function () {
    $c = $this->postJson($this->url, ['title' => 'C', 'dependency_ids' => [$this->b]])->json('data.id');
    $this->postJson("/api/cards/$this->b/archive")->assertNoContent();
    $this->getJson("$this->url/$c")->assertJsonPath('data.blocked', false)->assertJsonPath('data.dependency_ids', []);
    $this->patchJson("$this->url/$this->a", ['dependency_ids' => [$c]])->assertUnprocessable();
    $this->postJson("/api/cards/$this->b/restore")->assertNoContent();
    $this->getJson("$this->url/$c")->assertJsonPath('data.blocked', true);
    $this->deleteJson("$this->url/$this->b")->assertNoContent();
    $this->getJson("$this->url/$c")->assertJsonPath('data.blocked', false);
});
